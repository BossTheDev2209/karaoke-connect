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

// A singer reads ahead, so a line takes its place before it is sung. That also covers its 260 ms entrance.
export const LINE_LEAD_SEC = 0.35;

/** The line to show: the next one a moment early. `index` is the last line started, -1 before the first. */
export function leadIndex(lyrics: LyricLine[], index: number, time: number): number {
  const next = lyrics[index + 1];
  if (!next || time < next.time - LINE_LEAD_SEC) return index;
  // A very short line still gets half of its own time.
  const line = lyrics[index];
  if (line && time < (line.time + next.time) / 2) return index;
  // Of lines that start together the last one is shown, as it is once they are sung.
  let to = index + 1;
  while (lyrics[to + 1]?.time === next.time) to++;
  return to;
}

// The dots are full when the next line takes their place.
const brk = (from: number, to: number, time: number): LyricPhase =>
  ({ kind: 'break', progress: Math.min(1, Math.max(0, (time - from) / (to - LINE_LEAD_SEC - from))) });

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

// The count-in needs 5 s, and a skip that saves less than 3 s is not worth a button.
const SKIP_LEAD_SEC = 5;
const SKIP_MIN_SEC = 3;

/** Where "Skip intro" goes, in lyric time: just before the first line. Null when there is nothing worth skipping. */
export function introSkip(lyrics: LyricLine[], index: number, time: number): number | null {
  if (index >= 0 || !lyrics.length) return null;
  const to = lyrics[0].time - SKIP_LEAD_SEC;
  return to - time >= SKIP_MIN_SEC ? to : null;
}

// Shorter silences are over before a count could be read.
const COUNT_MIN_SILENCE_SEC = 3;

/** 5..1 near the end of a silence longer than 3 s, when the next line is about to start. */
export function lineCountdown(lyrics: LyricLine[], index: number, time: number): number | null {
  const next = lyrics[index + 1];
  if (!next) return null;
  const line = lyrics[index];
  const from = line ? singingEnd(line) : 0;
  const left = Math.ceil(next.time - time);
  return next.time - from > COUNT_MIN_SILENCE_SEC && time >= from && left >= 1 && left <= 5 ? left : null;
}
