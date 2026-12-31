import { useState, useEffect, useCallback, useRef } from 'react';
import { Song, LyricLine } from '@/types/karaoke';
import { supabase } from '@/integrations/supabase/client';
import { parsePlainLyrics, parseSyncedLyrics } from '@/lib/lrc';
import { lookupLrclib } from '@/lib/lrclib';
import { scriptFits } from '../../supabase/functions/fetch-lyrics/lyricMatch';
import { recordingQuery } from '../../supabase/functions/fetch-lyrics/recording';
import { answers, readLyricsCache, writeLyricsCache } from '@/lib/lyricsCache';

export type LyricStatus = 'pending' | 'loading' | 'loaded' | 'error' | 'not_found';

export interface PreloadedLyrics {
  songId: string;
  status: LyricStatus;
  lyrics: LyricLine[];
  isSynced: boolean;
  source: string | null;
}

interface UseLyricsPreloadReturn {
  preloadedLyrics: Map<string, PreloadedLyrics>;
  getLyricsForSong: (songId: string) => PreloadedLyrics | undefined;
  getStatusForSong: (songId: string) => LyricStatus;
}

type Loaded = Omit<PreloadedLyrics, 'songId'>;
type LyricsPayload = { syncedLyrics?: string | null; plainLyrics?: string | null; source?: string | null };

export const toPreloaded = (data: LyricsPayload): Loaded => {
  const source = data?.source ?? null;
  const synced = data?.syncedLyrics ? parseSyncedLyrics(data.syncedLyrics) : [];
  if (synced.length) return { status: 'loaded', lyrics: synced, isSynced: true, source };
  // Synced text with no timed lines in it is still text worth reading.
  const text = data?.plainLyrics || data?.syncedLyrics;
  const plain = text ? parsePlainLyrics(text) : [];
  if (plain.length) return { status: 'loaded', lyrics: plain, isSynced: false, source };
  return { status: 'not_found', lyrics: [], isSynced: false, source };
};

/** The song's lyrics, following the room's choice if it has one. Null: that choice gave nothing. */
export async function loadLyrics(song: Song): Promise<Loaded | null> {
  const pick = song.lyricPick;
  const hit = song.videoId ? readLyricsCache(song.videoId) : null;
  // Refresh automatic entries once when their video can use catalog matching.
  const suspect = !!hit && !hit.override && (
    ((hit.v ?? 1) < 8 && !!recordingQuery(song)) ||
    ((hit.v ?? 1) < 6 && !scriptFits(song.title, hit.syncedLyrics || hit.plainLyrics))
  );
  if (hit && !suspect && answers(hit, pick?.at)) return toPreloaded(hit);

  let data: LyricsPayload & { catalogUnavailable?: boolean; attempts?: { status: string }[] };
  const query = pick?.title ? { title: pick.title, artist: pick.artist } : undefined;
  if (pick?.lrclibId !== undefined) {
    const [track] = await lookupLrclib({ id: pick.lrclibId });
    data = { syncedLyrics: track?.syncedLyrics, plainLyrics: track?.plainLyrics, source: 'lrclib' };
  } else {
    const reply = await supabase.functions.invoke('fetch-lyrics', {
      body: {
        artist: song.artist,
        title: song.title,
        // Exact names must find the same entry the search did, so the video's length stays out of it.
        duration: query ? undefined : song.duration,
        videoId: song.videoId,
        provider: pick?.provider ?? 'auto',
        query,
      },
    });
    if (reply.error) throw reply.error;
    data = reply.data;
  }

  const found = toPreloaded(data);
  if (pick && found.status !== 'loaded') return null;

  // A miss caused by provider errors/timeouts is transient: don't pin it as "not found" for a day.
  const providerDown = data?.catalogUnavailable || (data?.attempts ?? []).some((a) => a.status === 'error' || a.status === 'timeout');
  const transientMiss = found.status !== 'loaded' && providerDown;
  if (song.videoId && !transientMiss) writeLyricsCache(song.videoId, {
    syncedLyrics: data?.syncedLyrics ?? null,
    plainLyrics: data?.plainLyrics ?? null,
    source: data?.source ?? null,
    override: pick ? { provider: pick.provider, query } : undefined,
    provisional: data?.catalogUnavailable || (providerDown && !data?.syncedLyrics?.includes('<')) || undefined,
    pick: pick?.at,
    savedAt: Date.now(),
  });
  return found;
}

export const useLyricsPreload = (
  queue: Song[],
  currentIndex: number,
  /** A choice found nothing, so the lyrics stay as they were. */
  onPickMissed?: (song: Song) => void,
): UseLyricsPreloadReturn => {
  const [preloadedLyrics, setPreloadedLyrics] = useState<Map<string, PreloadedLyrics>>(new Map());
  // The choice already asked for, per song id: each song and each new choice is loaded once.
  const askedRef = useRef<Map<string, number | undefined>>(new Map());
  // Per-song request counter: a response is applied only if no newer request started since.
  const requestRef = useRef<Map<string, number>>(new Map());
  const missedRef = useRef(onPickMissed);
  missedRef.current = onPickMissed;

  const run = useCallback(async (song: Song) => {
    askedRef.current.set(song.id, song.lyricPick?.at);
    const ticket = (requestRef.current.get(song.id) ?? 0) + 1;
    requestRef.current.set(song.id, ticket);
    const stale = () => requestRef.current.get(song.id) !== ticket;
    // Shown lyrics stay up while others are fetched; `keepShown` leaves them up after a failure too.
    const setEntry = (entry: Loaded, keepShown = false) =>
      setPreloadedLyrics((prev) => {
        if (keepShown && prev.get(song.id)?.status === 'loaded') return prev;
        return new Map(prev).set(song.id, { songId: song.id, ...entry });
      });
    setEntry({ status: 'loading', lyrics: [], isSynced: false, source: null }, true);

    const attempt = async (s: Song) => {
      try {
        return await loadLyrics(s);
      } catch (err) {
        console.error('Error loading lyrics for:', s.title, err);
        return undefined;
      }
    };

    const result = await attempt(song);
    if (stale()) return;
    if (song.lyricPick && !result) {
      missedRef.current?.(song);
      // Load as if nobody had chosen. It only shows where nothing is up yet (a reload, a late joiner).
      const usual = await attempt({ ...song, lyricPick: undefined });
      if (!stale()) setEntry(usual ?? { status: 'error', lyrics: [], isSynced: false, source: null }, true);
      return;
    }
    setEntry(result ?? { status: 'error', lyrics: [], isSynced: false, source: null }, !result);
  }, []);

  // Preload the current song and up to five after it
  useEffect(() => {
    for (const song of queue.slice(Math.max(0, currentIndex), currentIndex + 6)) {
      if (!askedRef.current.has(song.id) || askedRef.current.get(song.id) !== song.lyricPick?.at) void run(song);
    }
  }, [queue, currentIndex, run]);

  const getLyricsForSong = useCallback((songId: string) => preloadedLyrics.get(songId), [preloadedLyrics]);

  const getStatusForSong = useCallback(
    (songId: string): LyricStatus => preloadedLyrics.get(songId)?.status || 'pending',
    [preloadedLyrics],
  );

  return { preloadedLyrics, getLyricsForSong, getStatusForSong };
};
