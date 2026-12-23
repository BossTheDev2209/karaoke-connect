import type { LyricLine, Voice } from '@/types/karaoke';

const COLOURS = 5;

/** Value for `data-voice`, which picks the colours in index.css. The first singer keeps the plain look. */
export const voiceKey = (voice: Voice | undefined): string | undefined => {
  if (voice === undefined) return undefined;
  if (voice === 'all') return 'all';
  const n = ((voice - 1) % COLOURS) + 1;
  return n === 1 ? undefined : String(n);
};

/** Backing vocals are written in brackets by every source: "All along (all along)". */
export function backingRuns(text: string): { text: string; backing: boolean }[] {
  return text.split(/([(（][^()（）]*[)）])/).filter(Boolean).map((part) => ({ text: part, backing: /^[(（]/.test(part) && /[)）]$/.test(part) }));
}

/** For words whose texts join to a line: whether each one belongs to the backing vocals. */
export function backingWords(words: { text: string }[]): boolean[] {
  const flags = backingRuns(words.map((w) => w.text).join('')).flatMap((r) => Array.from({ length: r.text.length }, () => r.backing));
  let at = 0;
  return words.map(({ text }) => {
    const first = at + Math.max(0, text.search(/\S/));
    at += text.length;
    return !!flags[first];
  });
}

// "Name: words" or "(Name) : words" is not enough to be a singer, "He said: go" looks the same. See the counts below.
const LABEL = /^\s*[[(（【]?([^\s:：()（）[\]【】<>][^:：()（）[\]【】<>]{0,23}?)[\])）】]?\s*[:：](?!\d)\s*/;
// Credits and quoted speech, which can come back just as often as a singer does.
const NOT_SINGER = /词|詞|曲|吉他|和声|和聲|制作|製作|混音|录音|錄音|^(OP|SP)$|\b(says?|said|sings?|sang|asks?|asked|told|goes|went|like)$|^[^\p{L}]*$/iu;
const EVERYONE = /^(all|both|everyone|together|duet|合唱?|齐唱?|全員|全员|ทุกคน|พร้อมกัน|ร่วมกัน|ทั้งคู่|คู่)$/i;
const SINGER = /^(男|女|male|female|man|woman|boy|girl|ชาย|หญิง|ช|ญ)$/i;

/** Removes the first `count` characters of a line, from its words too. */
function cut(line: LyricLine, count: number): LyricLine {
  let left = count;
  const words = line.words?.flatMap((w) => {
    const gone = Math.min(left, w.text.length);
    left -= gone;
    return gone < w.text.length ? [{ ...w, text: w.text.slice(gone) }] : [];
  });
  return { ...line, text: line.text.slice(count), ...(words && { words }) };
}

/**
 * Reads singers written into the text ("Anna: ...", "男：..."). A name counts when it comes back with other words, or is a
 * known word such as "Both", and only when there are two of them: credits ("作词：...") appear once.
 */
export function readVoiceLabels(lines: LyricLine[]): LyricLine[] {
  if (lines.some((l) => l.voice !== undefined)) return lines;
  const found = lines.map((l) => l.text.match(LABEL));
  const seen = new Map<string, Set<string>>();
  lines.forEach(({ text }, i) => {
    const name = found[i]?.[1].trim();
    if (name && !NOT_SINGER.test(name)) seen.set(name, (seen.get(name) ?? new Set()).add(text));
  });
  const singers = [...seen].filter(([name, texts]) => texts.size >= 2 || EVERYONE.test(name) || SINGER.test(name)).map(([name]) => name);
  if (singers.length < 2) return lines;
  const solo = singers.filter((name) => !EVERYONE.test(name));
  let voice: Voice | undefined;
  return lines.flatMap((line, i) => {
    const name = found[i]?.[1].trim();
    if (name === undefined || !singers.includes(name)) return [voice === undefined ? line : { ...line, voice }];
    voice = EVERYONE.test(name) ? 'all' : solo.indexOf(name) + 1;
    const rest = cut(line, found[i]![0].length);
    return rest.text ? [{ ...rest, voice }] : []; // a name alone on its line is for the lines below it
  });
}
