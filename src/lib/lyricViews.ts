import type { LyricLine } from '@/types/karaoke';
import { timedWords, type TimedWord } from '@/lib/karaokeWords';
import { isThaiSong, timeChunks, type RomanChunk } from '@/lib/romanChunks';

export type LyricView = 'original' | 'both' | 'romanized' | 'romanizedOnly';

/** In menu order; their names are in the dictionary under `lyricsPanel.view`. */
const standard: LyricView[] = ['original', 'both', 'romanized'];
const foreign: LyricView[] = [...standard, 'romanizedOnly'];
export const lyricViews = (group: LyricGroup) => group === 'thai' ? standard : foreign;

/** Thai songs and the rest keep their own choice: romaji for Japanese says nothing about Thai. */
export type LyricGroup = 'thai' | 'foreign';
export const lyricGroup = (lyrics: LyricLine[]): LyricGroup => (isThaiSong(lyrics) ? 'thai' : 'foreign');

export const viewKey = (group: LyricGroup) => `kc:lyric-view:${group}`;
// The one choice from before there were two. It was almost always made for another script.
const OLD_KEY = 'kc:lyric-view';

/** The stored choice for a group, or null. `get` is localStorage's getItem. */
export function storedView(group: LyricGroup, get: (key: string) => string | null): LyricView | null {
  const v = get(viewKey(group)) ?? (group === 'foreign' ? get(OLD_KEY) : null);
  return lyricViews(group).find((view) => view === v) ?? null;
}

/** Until someone chooses: Thai stays as written, other scripts get the romanized line too. */
export const resolveView = (choice: LyricView | null, group: LyricGroup): LyricView => choice ?? (group === 'thai' ? 'original' : 'both');

export interface LineText { text: string; words: TimedWord[]; roman: boolean }

/** The main line and, if wanted, the one under it. A line that cannot be romanized shows the original. */
export function lineViews(line: LyricLine, nextLineTime: number | undefined, chunks: RomanChunk[] | undefined, view: LyricView): [LineText, LineText?] {
  const words = timedWords(line, nextLineTime);
  const original: LineText = { text: line.text, words, roman: false };
  if (view === 'original' || !chunks?.length) return [original];
  const roman: LineText = { text: chunks.map((c) => c.text).join(''), words: timeChunks(chunks, words), roman: true };
  if (view === 'romanizedOnly') return [roman];
  return view === 'both' ? [original, roman] : [roman, original];
}
