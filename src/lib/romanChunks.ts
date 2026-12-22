import type { LyricLine } from '@/types/karaoke';
import type { TimedWord } from '@/lib/karaokeWords';
import { containsCJK, romanizeLines } from '@/lib/romanization';
import { thaiChunks, type RomanChunk } from '@/lib/thaiRoman';

export type { RomanChunk };
export type Romanized = Record<string, RomanChunk[]>;

const THAI = /[\u0e01-\u0e5b]/;
export const isThaiSong = (lyrics: LyricLine[]) => lyrics.some((l) => THAI.test(l.text));
export const canRomanize = (lyrics: LyricLine[]) => lyrics.some((l) => THAI.test(l.text) || containsCJK(l.text));

// shortcut: CJK engines give no source positions, so each word takes its share of the line by length.
export function spacedChunks(roman: string): RomanChunk[] {
  const words = roman.match(/\S+\s*/g) ?? [];
  const total = words.join('').length || 1;
  let at = 0;
  return words.map((text) => {
    const from = at / total;
    at += text.length;
    return { text, from, to: at / total };
  });
}

/** Gives every romanized chunk the times its part of the original line is sung. Empty without word timing. */
export function timeChunks(chunks: RomanChunk[], words: TimedWord[]): TimedWord[] {
  if (!words.length) return [];
  const total = words.reduce((n, w) => n + w.text.length, 0);
  // `ending` picks the earlier word on a boundary, so a chunk does not wait through the pause after it.
  const timeAt = (fraction: number, ending: boolean) => {
    const x = fraction * total;
    let start = 0;
    for (const word of words) {
      const next = start + word.text.length;
      if (ending ? x <= next + 1e-6 : x < next - 1e-6) {
        return word.time + ((x - start) / word.text.length) * (word.end - word.time);
      }
      start = next;
    }
    return words[words.length - 1].end;
  };
  return chunks.map((c) => {
    const time = timeAt(c.from, false);
    return { text: c.text, time, end: Math.max(time + 0.01, timeAt(c.to, true)) };
  });
}

// One romanization per loaded song, shared by the stage, big lyrics and the panel.
const cache = new WeakMap<LyricLine[], Promise<Romanized>>();

export function romanizeSong(lyrics: LyricLine[]): Promise<Romanized> {
  let pending = cache.get(lyrics);
  if (!pending) {
    pending = (async () => {
      const lines = lyrics.map((l) => l.text);
      const out: Romanized = {};
      for (const [text, roman] of Object.entries(await romanizeLines(lines.filter((l) => !THAI.test(l))))) {
        out[text] = spacedChunks(roman);
      }
      if (lines.some((l) => THAI.test(l))) {
        const { analyze } = await import('thai-rtgs');
        for (const text of lines) if (THAI.test(text)) out[text] = thaiChunks(analyze(text));
      }
      return out;
    })();
    cache.set(lyrics, pending);
    pending.catch(() => cache.delete(lyrics));
  }
  return pending;
}
