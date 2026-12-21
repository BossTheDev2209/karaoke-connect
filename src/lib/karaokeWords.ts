import type { LyricLine } from '@/types/karaoke';

export interface TimedWord { text: string; time: number; end: number }

const LONG = 8; // characters; some sources time a whole Thai phrase as one word
const LAST_WORD_SEC = 1.5;
const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null;

function pieces(text: string): string[] {
  if (!segmenter || text.length <= LONG) return [text];
  const out: string[] = [];
  for (const { segment, isWordLike } of segmenter.segment(text)) {
    if (isWordLike || out.length === 0) out.push(segment);
    else out[out.length - 1] += segment; // spaces and punctuation stay with the word before
  }
  return out;
}

/** The words of a line with a start and an end each. Empty when the line has no word timing. */
export function timedWords(line: LyricLine, nextLineTime = Infinity): TimedWord[] {
  const words = line.words ?? [];
  return words.flatMap((w, i) => {
    const end = Math.max(w.time + 0.05, w.end ?? words[i + 1]?.time ?? Math.min(nextLineTime, w.time + LAST_WORD_SEC));
    const parts = pieces(w.text);
    const perChar = (end - w.time) / w.text.length;
    let time = w.time;
    return parts.map((text) => {
      const start = time;
      time += text.length * perChar;
      return { text, time: start, end: time };
    });
  });
}

/** How much of the word has been sung, 0 to 1. */
export function wordProgress(w: TimedWord, t: number): number {
  return Math.min(1, Math.max(0, (t - w.time) / (w.end - w.time)));
}
