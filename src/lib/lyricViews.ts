import type { LyricLine } from '@/types/karaoke';
import { timedWords, type TimedWord } from '@/lib/karaokeWords';
import { timeChunks, type RomanChunk } from '@/lib/romanChunks';

export type LyricView = 'original' | 'both' | 'romanized';

export const LYRIC_VIEWS: { value: LyricView; label: string }[] = [
  { value: 'original', label: 'Original only' },
  { value: 'both', label: 'Original with romanized below' },
  { value: 'romanized', label: 'Romanized with original below' },
];

/** Until someone chooses: Thai stays as written, other scripts get the romanized line too. */
export const resolveView = (choice: LyricView | null, thaiSong: boolean): LyricView => choice ?? (thaiSong ? 'original' : 'both');

export interface LineText { text: string; words: TimedWord[]; roman: boolean }

/** The main line and, if wanted, the one under it. A line that cannot be romanized shows the original. */
export function lineViews(line: LyricLine, nextLineTime: number | undefined, chunks: RomanChunk[] | undefined, view: LyricView): [LineText, LineText?] {
  const words = timedWords(line, nextLineTime);
  const original: LineText = { text: line.text, words, roman: false };
  if (view === 'original' || !chunks?.length) return [original];
  const roman: LineText = { text: chunks.map((c) => c.text).join(''), words: timeChunks(chunks, words), roman: true };
  return view === 'both' ? [original, roman] : [roman, original];
}
