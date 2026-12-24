import { parsePlaylistLink } from '../../supabase/functions/playlist-import/link';
import type { Song, YouTubeSearchResult } from '@/types/karaoke';
import { isTrack, trackKey, type BlockItem, type SearchMode, type TrackItem } from '@/lib/playlistStore';
import { strings } from '@/lib/i18n';

/** The playlist link in pasted text, which may be a share message with words around it. */
export const findPlaylistLink = (text: string) => text.split(/\s+/).find((word) => parsePlaylistLink(word)) ?? null;

export type LinkProblem = 'mix' | 'album' | 'shortLink' | 'private';

const problemOf = (word: string): LinkProblem | null => {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(word) ? word : `https://${word}`);
  } catch {
    return null;
  }
  const { hostname: host, pathname: path } = url;
  if (host === 'spotify.link' || host === 'spotify.app.link') return 'shortLink';
  if (host === 'open.spotify.com' || host === 'music.apple.com') {
    if (/\/album\//.test(path)) return 'album';
    return /\/(collection|library)\b/.test(path) ? 'private' : null;
  }
  if (!/^((www|m|music)\.)?youtube\.com$|^youtu\.be$/.test(host)) return null;
  const list = url.searchParams.get('list') ?? '';
  if (/^(LL|LM|WL)$/.test(list)) return 'private';
  return list.startsWith('RD') ? 'mix' : null;
};

/** Why a link to a music service cannot be saved, when more can be said than "not a playlist". */
export const linkProblem = (text: string) => text.split(/\s+/).map(problemOf).find(Boolean) ?? null;

export const CHUNK = 10;
// YouTube stops answering a server that asks in bursts.
const PAUSE_MS = 2000;

interface ImportTrack { title: string; artist: string; durationSec: number }
export interface ImportReply { error?: string; name?: string; total?: number; tracks?: ImportTrack[]; songs?: (YouTubeSearchResult | null)[]; /** Positions of songs YouTube gave no answer for. */ unanswered?: number[] }
export type ImportCall = (body: object, signal?: AbortSignal) => Promise<ImportReply>;

const newId = () => globalThis.crypto?.randomUUID?.() ?? `song-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export const toSong = (v: YouTubeSearchResult, userId: string): Song => ({
  id: newId(), videoId: v.videoId, title: v.title, artist: v.channelTitle, thumbnail: v.thumbnail, duration: v.duration, addedBy: userId,
});

/** A saved song as a new queue entry. */
export const forQueue = (song: Song, userId: string): Song => ({ ...song, id: newId(), addedBy: userId });

/** Reads a playlist without looking any song up on YouTube. */
export async function readPlaylist(url: string, userId: string, call: ImportCall, signal?: AbortSignal) {
  const reply = await call({ url }, signal);
  signal?.throwIfAborted();
  if (reply.error) throw new Error(reply.error);
  const items: BlockItem[] = reply.songs
    ? reply.songs.filter((v): v is YouTubeSearchResult => !!v).map((v) => toSong(v, userId))
    : (reply.tracks ?? []).map(({ title, artist, durationSec }) => ({ id: newId(), title, artist, durationSec }));
  return { name: reply.name || strings().playlist.fallbackName, total: reply.total ?? 0, items };
}

/** Finds tracks on YouTube, one request at a time and never the same song twice. */
export function createLookup(call: ImportCall) {
  // Found songs stay here; a miss or a failure is forgotten, so it can be tried again.
  const known = new Map<string, Promise<Song | null>>();
  let tail: Promise<unknown> = Promise.resolve();

  const lookup = (tracks: TrackItem[], karaoke: boolean): Promise<(Song | null)[]> => {
    const key = (t: TrackItem) => `${karaoke}${trackKey(t)}`;
    const fresh = [...new Map(tracks.filter((t) => !known.has(key(t))).map((t) => [key(t), t])).values()];
    if (fresh.length) {
      const request = tail.then(async () => {
        const reply = await call({ tracks: fresh.map(({ title, artist, durationSec }) => ({ title, artist, durationSec })), karaoke });
        if (reply.error) throw new Error(reply.error);
        return reply;
      });
      tail = request.catch(() => {});
      fresh.forEach((t, i) => {
        const song = request.then(({ songs = [], unanswered = [] }) => {
          if (unanswered.includes(i)) throw new Error('unavailable');
          return songs[i] ? toSong(songs[i], '') : null;
        });
        known.set(key(t), song);
        song.then((s) => { if (!s) known.delete(key(t)); }, () => known.delete(key(t)));
      });
    }
    return Promise.all(tracks.map((t) => known.get(key(t))));
  };
  /** Settles when no request is running or waiting. */
  lookup.idle = () => tail;
  return lookup;
}

/** Rejects as soon as the signal aborts; the work itself goes on. */
const unlessAborted = <T>(work: Promise<T>, signal: AbortSignal) =>
  new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    signal.addEventListener('abort', abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });

export interface AddAllOptions {
  items: BlockItem[];
  mode: SearchMode;
  lookup: ReturnType<typeof createLookup>;
  /** Songs just looked up, by item id. Called even after a cancel: the lookup is already paid for. */
  onFound: (found: Map<string, Song>) => void;
  /** Called in block order with the songs to queue and the items now dealt with. */
  onSongs: (songs: Song[], items: BlockItem[]) => void;
  signal: AbortSignal;
  pause?: number;
}

/** Queues a block in order, looking up what is missing in chunks. Returns the names not found. */
export async function addAll({ items, mode, lookup, onFound, onSongs, signal, pause = PAUSE_MS }: AddAllOptions) {
  const needsLookup = (item: BlockItem): item is TrackItem => isTrack(item) && !item.found?.[mode];
  const missed: string[] = [];
  const found = new Map<string, Song>();
  const deliver = (part: BlockItem[]) => {
    const songs = part.flatMap((item) => {
      const song = isTrack(item) ? item.found?.[mode] ?? found.get(item.id) : item;
      if (!song && isTrack(item)) missed.push(`${item.title} - ${item.artist}`);
      return song ? [song] : [];
    });
    onSongs(songs, part);
  };

  let asked = false;
  for (let start = 0; start < items.length;) {
    signal.throwIfAborted();
    let end = start;
    // What needs no lookup goes first, so it is queued even when YouTube is not answering.
    while (end < items.length && !needsLookup(items[end])) end += 1;
    if (end === start) {
      const missing: TrackItem[] = [];
      for (; end < items.length && missing.length < CHUNK; end += 1) {
        const item = items[end];
        if (needsLookup(item)) missing.push(item);
      }
      if (asked) await unlessAborted(new Promise((resolve) => setTimeout(resolve, pause)), signal);
      await unlessAborted(lookup.idle(), signal);
      asked = true;
      const request = lookup(missing, mode === 'karaoke').then((songs) => {
        const got = new Map(missing.flatMap((t, i) => (songs[i] ? [[t.id, songs[i]] as const] : [])));
        got.forEach((song, id) => found.set(id, song));
        onFound(got);
      });
      await unlessAborted(request, signal);
    }
    deliver(items.slice(start, end));
    start = end;
  }
  return missed;
}
