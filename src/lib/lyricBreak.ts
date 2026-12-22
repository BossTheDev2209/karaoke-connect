import type { LyricLine } from '@/types/karaoke';

// Breaths and ordinary gaps between lines stay under this; it also leaves the dots time to read as a count-in.
export const BREAK_MIN_SEC = 4;
const EST_SEC_PER_CHAR = 0.4;
const EST_MIN_SEC = 8;

export type LyricPhase = { kind: 'line' } | { kind: 'break'; progress: number } | { kind: 'over' };

// No end in the source: allow 0.4 s per non-space character (Thai has no word spaces) and at least 8 s past the last known start.
const singingEnd = (line: LyricLine) =>
  line.end ?? Math.max(
    line.time + EST_SEC_PER_CHAR * line.text.replace(/\s/g, '').length,
    (line.words?.[line.words.length - 1]?.time ?? line.time) + EST_MIN_SEC,
  );

const brk = (from: number, to: number, time: number): LyricPhase =>
  ({ kind: 'break', progress: Math.min(1, Math.max(0, (time - from) / (to - from))) });

/** What the screen shows at `time`; `index` is the last line started, -1 before the first. */
export function lyricPhase(lyrics: LyricLine[], index: number, time: number): LyricPhase {
  const line = lyrics[index];
  const next = lyrics[index + 1];
  if (!line) return next && next.time >= BREAK_MIN_SEC ? brk(0, next.time, time) : { kind: 'line' };
  // The last line is only cleared when the source says where it ends: a guess could cut a held note.
  if (!next) return line.end !== undefined && time >= line.end ? { kind: 'over' } : { kind: 'line' };
  const end = singingEnd(line);
  return next.time - end >= BREAK_MIN_SEC && time >= end ? brk(end, next.time, time) : { kind: 'line' };
}
