import { useEffect, useState } from 'react';
import type { LyricLine } from '@/types/karaoke';
import { romanizeSong, type Romanized } from '@/lib/romanChunks';
import { detectSongLanguage, getRomanizationError, getRomanizationStatus } from '@/lib/romanization';

const NONE: Romanized = {};

/** Romanization of the song's lines, loaded only while `wanted`. */
export const useRomanized = (lyrics: LyricLine[], wanted: boolean) => {
  const [result, setResult] = useState<{ lyrics: LyricLine[]; map: Romanized; error: string | null } | null>(null);

  useEffect(() => {
    if (!wanted || !lyrics.length) return;
    let alive = true;
    romanizeSong(lyrics).then(
      (map) => {
        if (!alive) return;
        // Kanji fell back to kana only: say so.
        const failed = getRomanizationStatus() === 'failed' && detectSongLanguage(lyrics.map((l) => l.text)) === 'japanese';
        setResult({ lyrics, map, error: failed ? getRomanizationError()?.message ?? 'Romaji engine failed' : null });
      },
      (e) => alive && setResult({ lyrics, map: NONE, error: e instanceof Error ? e.message : String(e) }),
    );
    return () => { alive = false; };
  }, [lyrics, wanted]);

  const current = wanted && result?.lyrics === lyrics ? result : null;
  return { romanized: current?.map ?? NONE, error: current?.error ?? null };
};
