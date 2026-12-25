import type { LyricLine, Song } from '@/types/karaoke';

// Seconds, each way: a music video can tell a story for more than a minute before the song starts.
export const MAX_LYRIC_OFFSET = 120;
export const LYRIC_OFFSETS_MAX = 200;

const KEY = 'kc:lyricOffset:v1';

export function clampOffset(seconds: unknown): number {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return 0;
  const rounded = Math.round(seconds * 10) / 10;
  return Math.min(MAX_LYRIC_OFFSET, Math.max(-MAX_LYRIC_OFFSET, rounded)) || 0;
}

/** The offset that makes the line timed at `lineTime` start at `position` in the video. */
export const syncOffset = (position: number, lineTime: number): number => clampOffset(position - lineTime);

/** The room's value, else the one saved for everyone, else this device's, else none. An explicit 0 is a value. */
export const resolveOffset = (room: number | undefined, remembered: number | null, shared?: number | null): number =>
  clampOffset(room ?? shared ?? remembered ?? 0);

/** Tells lyrics apart by how they are timed: an offset made for one version is wrong for another. */
export const lyricsKey = (lyrics: Pick<LyricLine, 'time'>[]): string | null =>
  lyrics.length ? `${lyrics.length}:${lyrics[0].time.toFixed(1)}:${lyrics[lyrics.length - 1].time.toFixed(1)}` : null;

type Entry = [videoId: string, offset: number];

const resolveStore = (store?: Storage): Storage | null => {
  try {
    return store ?? (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
};

// Oldest first.
const readEntries = (store: Storage | null): Entry[] => {
  try {
    const parsed: unknown = JSON.parse(store?.getItem(KEY) ?? '[]');
    return Array.isArray(parsed)
      ? parsed.filter((e): e is Entry => Array.isArray(e) && typeof e[0] === 'string' && Number.isFinite(e[1]))
      : [];
  } catch {
    return [];
  }
};

const writeEntries = (store: Storage | null, entries: Entry[]) => {
  try {
    store?.setItem(KEY, JSON.stringify(entries.slice(-LYRIC_OFFSETS_MAX)));
  } catch {
    // Full or blocked storage: the room still has the value.
  }
};

export function readLyricOffset(videoId: string, store?: Storage): number | null {
  const entry = readEntries(resolveStore(store)).find(([id]) => id === videoId);
  return entry ? clampOffset(entry[1]) : null;
}

export function writeLyricOffset(videoId: string, offset: number, store?: Storage): void {
  const target = resolveStore(store);
  writeEntries(target, [...readEntries(target).filter(([id]) => id !== videoId), [videoId, clampOffset(offset)]]);
}

export function forgetLyricOffset(videoId: string, store?: Storage): void {
  const target = resolveStore(store);
  writeEntries(target, readEntries(target).filter(([id]) => id !== videoId));
}

/** The queue with one song changed, or null when the song is gone or nothing would change. */
export function patchSong(queue: Song[], songId: string, patch: Partial<Song>): Song[] | null {
  const song = queue.find((item) => item.id === songId);
  if (!song || (Object.keys(patch) as (keyof Song)[]).every((key) => song[key] === patch[key])) return null;
  return queue.map((item) => (item === song ? { ...song, ...patch } : item));
}
