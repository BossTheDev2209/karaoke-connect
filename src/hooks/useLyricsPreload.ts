import { useState, useEffect, useCallback, useRef } from 'react';
import { Song, LyricLine } from '@/types/karaoke';
import { supabase } from '@/integrations/supabase/client';
import { parsePlainLyrics, parseSyncedLyrics } from '@/lib/lrc';
import { readLyricsCache, writeLyricsCache } from '@/lib/lyricsCache';

export type LyricStatus = 'pending' | 'loading' | 'loaded' | 'error' | 'not_found';

export interface PreloadedLyrics {
  songId: string;
  status: LyricStatus;
  lyrics: LyricLine[];
  isSynced: boolean;
  source: string | null;
}

interface LoadOptions {
  provider?: string;
  query?: { title: string; artist?: string };
  bypassCache?: boolean;
}

interface UseLyricsPreloadReturn {
  preloadedLyrics: Map<string, PreloadedLyrics>;
  getLyricsForSong: (songId: string) => PreloadedLyrics | undefined;
  getStatusForSong: (songId: string) => LyricStatus;
  refetch: (song: Song, opts: Pick<LoadOptions, 'provider' | 'query'>) => Promise<void>;
  applyLyrics: (song: Song, data: LyricsPayload) => void;
}

type LyricsPayload = { syncedLyrics?: string | null; plainLyrics?: string | null; source?: string | null };

const toPreloaded = (data: LyricsPayload): Omit<PreloadedLyrics, 'songId'> => {
  const source = data?.source ?? null;
  if (data?.syncedLyrics) {
    return { status: 'loaded', lyrics: parseSyncedLyrics(data.syncedLyrics), isSynced: true, source };
  }
  if (data?.plainLyrics) {
    return { status: 'loaded', lyrics: parsePlainLyrics(data.plainLyrics), isSynced: false, source };
  }
  return { status: 'not_found', lyrics: [], isSynced: false, source };
};

// useLyrics' no-preload fallback only knows artist/title, so videoId/duration are optional (no videoId = no cache).
export async function loadLyrics(song: Pick<Song, 'artist' | 'title'> & Partial<Pick<Song, 'videoId' | 'duration'>>, opts?: LoadOptions): Promise<Omit<PreloadedLyrics, 'songId'>> {
  if (!opts?.bypassCache && song.videoId) {
    const hit = readLyricsCache(song.videoId);
    if (hit) return toPreloaded(hit);
  }

  const { data, error } = await supabase.functions.invoke('fetch-lyrics', {
    body: {
      artist: song.artist,
      title: song.title,
      duration: song.duration,
      videoId: song.videoId,
      provider: opts?.provider ?? 'auto',
      query: opts?.query,
    },
  });
  if (error) throw error;

  // A miss caused by provider errors/timeouts is transient: don't pin it as "not found" for a day.
  const providerDown = (data?.attempts ?? []).some((a: { status: string }) => a.status === 'error' || a.status === 'timeout');
  const transientMiss = !data?.syncedLyrics && !data?.plainLyrics && providerDown;
  if (song.videoId && !transientMiss) writeLyricsCache(song.videoId, {
    syncedLyrics: data?.syncedLyrics ?? null,
    plainLyrics: data?.plainLyrics ?? null,
    source: data?.source ?? null,
    override: opts?.provider || opts?.query ? { provider: opts.provider, query: opts.query } : undefined,
    provisional: (providerDown && !data?.syncedLyrics?.includes('<')) || undefined,
    savedAt: Date.now(),
  });
  return toPreloaded(data);
}

export const useLyricsPreload = (
  queue: Song[],
  currentIndex: number
): UseLyricsPreloadReturn => {
  const [preloadedLyrics, setPreloadedLyrics] = useState<Map<string, PreloadedLyrics>>(new Map());
  const loadingRef = useRef<Set<string>>(new Set());
  // Per-song request counter: a response is applied only if no newer request started since.
  const requestRef = useRef<Map<string, number>>(new Map());

  const setEntry = useCallback((songId: string, entry: Omit<PreloadedLyrics, 'songId'>) => {
    setPreloadedLyrics(prev => {
      const next = new Map(prev);
      next.set(songId, { songId, ...entry });
      return next;
    });
  }, []);

  const run = useCallback(async (song: Song, opts?: LoadOptions) => {
    const ticket = (requestRef.current.get(song.id) ?? 0) + 1;
    requestRef.current.set(song.id, ticket);
    loadingRef.current.add(song.id);
    setEntry(song.id, { status: 'loading', lyrics: [], isSynced: false, source: null });

    try {
      const result = await loadLyrics(song, opts);
      if (requestRef.current.get(song.id) === ticket) setEntry(song.id, result);
    } catch (err) {
      console.error('Error loading lyrics for:', song.title, err);
      if (requestRef.current.get(song.id) === ticket) {
        setEntry(song.id, { status: 'error', lyrics: [], isSynced: false, source: null });
      }
    } finally {
      if (requestRef.current.get(song.id) === ticket) loadingRef.current.delete(song.id);
    }
  }, [setEntry]);

  const fetchLyricsForSong = useCallback(async (song: Song) => {
    // Skip if already loading or loaded
    if (loadingRef.current.has(song.id)) return;

    const existing = preloadedLyrics.get(song.id);
    if (existing && existing.status !== 'pending') return;

    await run(song);
  }, [preloadedLyrics, run]);

  const refetch = useCallback(
    (song: Song, opts: Pick<LoadOptions, 'provider' | 'query'>) => {
      loadingRef.current.delete(song.id);
      return run(song, { ...opts, bypassCache: true });
    },
    [run]
  );


  // Lyrics the user chose by hand: cached like a fetch result, and any in-flight fetch is dropped.
  const applyLyrics = useCallback(
    (song: Song, data: LyricsPayload) => {
      requestRef.current.set(song.id, (requestRef.current.get(song.id) ?? 0) + 1);
      loadingRef.current.delete(song.id);
      writeLyricsCache(song.videoId, {
        syncedLyrics: data.syncedLyrics ?? null,
        plainLyrics: data.plainLyrics ?? null,
        source: data.source ?? null,
        override: { provider: data.source ?? undefined },
        savedAt: Date.now(),
      });
      setEntry(song.id, toPreloaded(data));
    },
    [setEntry]
  );

  // Preload lyrics for songs in queue
  useEffect(() => {
    if (queue.length === 0) return;

    // Prioritize: current song, next song, then rest
    const songsToPreload: Song[] = [];
    
    // Current song first
    if (queue[currentIndex]) {
      songsToPreload.push(queue[currentIndex]);
    }
    
    // Next song
    if (queue[currentIndex + 1]) {
      songsToPreload.push(queue[currentIndex + 1]);
    }
    
    // Then preload rest (up to 5 songs ahead)
    for (let i = currentIndex + 2; i < Math.min(queue.length, currentIndex + 6); i++) {
      if (queue[i]) {
        songsToPreload.push(queue[i]);
      }
    }

    // Start preloading
    songsToPreload.forEach(song => {
      const existing = preloadedLyrics.get(song.id);
      if (!existing || existing.status === 'pending') {
        fetchLyricsForSong(song);
      }
    });
  }, [queue, currentIndex, fetchLyricsForSong, preloadedLyrics]);

  // Mark new songs as pending
  useEffect(() => {
    queue.forEach(song => {
      if (!preloadedLyrics.has(song.id)) {
        setPreloadedLyrics(prev => {
          if (prev.has(song.id)) return prev; // don't clobber a 'loading' entry set this render
          const next = new Map(prev);
          next.set(song.id, {
            songId: song.id,
            status: 'pending',
            lyrics: [],
            isSynced: false,
            source: null,
          });
          return next;
        });
      }
    });
  }, [queue, preloadedLyrics]);

  const getLyricsForSong = useCallback((songId: string) => {
    return preloadedLyrics.get(songId);
  }, [preloadedLyrics]);

  const getStatusForSong = useCallback((songId: string): LyricStatus => {
    return preloadedLyrics.get(songId)?.status || 'pending';
  }, [preloadedLyrics]);

  return {
    preloadedLyrics,
    getLyricsForSong,
    getStatusForSong,
    refetch,
    applyLyrics,
  };
};
