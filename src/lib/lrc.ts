import type { LyricLine, LyricWord, Voice } from "@/types/karaoke";
import { readVoiceLabels } from "@/lib/lyricVoices";

const LINE_TAG = /\[(\d{2}):(\d{2})\.(\d{2})\]/;
const WORD_TAG = /<(\d{2}):(\d{2})\.(\d{2})>/g;
// Our own tag from fetch-lyrics: who sings from here on.
const VOICE_TAG = /^\[v:(\d+|all)\]$/;
// Empty, or only music notes: the source marking that nobody is singing.
const BLANK = /^[\s♩♪♫♬]*$/;

function toSeconds(m: number, s: number, cs: number): number {
  return m * 60 + s + cs / 100;
}

export function parseSyncedLyrics(lrc: string): LyricLine[] {
  const out: LyricLine[] = [];
  let voice: Voice | undefined;
  const add = (line: LyricLine) => out.push(voice === undefined ? line : { ...line, voice });
  const stop = (time: number) => {
    const prev = out[out.length - 1];
    if (prev && prev.end === undefined && time > prev.time) prev.end = time;
  };
  for (const raw of lrc.split("\n")) {
    const line = raw.trimEnd();
    const who = line.match(VOICE_TAG);
    if (who) voice = who[1] === "all" ? "all" : +who[1];
    const tag = line.match(LINE_TAG);
    if (!tag) continue; // skip [ar:]/[ti:]/blank metadata
    const time = toSeconds(+tag[1], +tag[2], +tag[3]);
    const rest = line.slice(tag[0].length);

    if (rest.includes("<")) {
      const words: LyricWord[] = [];
      // split on word tags, keeping the times
      const parts = rest.split(WORD_TAG); // [pre, m,s,cs, word, m,s,cs, word, ...]
      // parts[0] is any text before the first tag (usually empty)
      for (let i = 1; i < parts.length; i += 4) {
        const wTime = toSeconds(+parts[i], +parts[i + 1], +parts[i + 2]);
        const text = parts[i + 3] ?? "";
        if (text.trim()) words.push({ time: wTime, text: words.length ? text : text.trimStart() });
        else if (words.length) { // a tag with no text closes the word before it; a bare space stays attached to it
          const prev = words[words.length - 1];
          prev.end = wTime;
          prev.text += text;
        }
      }
      const text = words.map((w) => w.text).join("").trim();
      if (BLANK.test(text)) stop(time);
      else if (words[words.length - 1].end === undefined) add({ time, text, words });
      else add({ time, text, words, end: Math.max(...words.map((w) => w.end ?? w.time)) });
    } else {
      const text = rest.trim();
      if (BLANK.test(text)) stop(time);
      else add({ time, text });
    }
  }
  return readVoiceLabels(out);
}

export function parsePlainLyrics(plain: string): LyricLine[] {
  return plain
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .map((text) => ({ time: 0, text }));
}
