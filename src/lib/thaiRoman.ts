import type { AnalyzeResult, SyllableResult } from 'thai-rtgs';

/** A piece of a romanized line and the part of the original line (0 to 1) it is sung with. */
export interface RomanChunk { text: string; from: number; to: number }

// Words whose dictionary reading loses the vowel length or whose spelling the rules misread.
export const KARAOKE_WORDS: Record<string, string[]> = {
  อยู่: ['YOO'],
  อยาก: ['YAK'],
  อย่า: ['YA'],
  ก็: ['KOR'],
};

/** RTGS syllable to the spelling Thai karaoke videos use: no aspiration h, long vowels visible. */
export function karaokeSyllable(s: Pick<SyllableResult, 'roman' | 'initial' | 'vowel' | 'final'>): string {
  // Dictionary entries carry only the RTGS, so vowel length is unknown there.
  if (!s.vowel?.roman) return plain(s.roman);
  const initial = s.initial.thai.startsWith('จ') ? s.initial.roman.replace('ch', 'j') : plain(s.initial.roman);
  const spelled = s.vowel.thai;
  const final = s.final.roman;
  let vowel = s.vowel.roman;
  if (spelled.includes('ี') && vowel === 'i') vowel = 'ee';
  else if (spelled.includes('ู')) vowel = 'oo';
  else if (spelled === '-อ' && !final) vowel = 'or';
  else if (vowel === 'oe' && final !== 'i') vowel = 'er';
  let end = final;
  if (final === 'o' && (vowel === 'ae' || vowel === 'e' || vowel === 'i')) end = 'w';
  if (final === 'i' && (vowel === 'ua' || vowel === 'uea')) end = 'y';
  return (initial + vowel + end).toUpperCase();
}

const plain = (rtgs: string) => rtgs.replace(/kh/g, 'k').replace(/ph/g, 'p').replace(/th/g, 't').toUpperCase();

/** Hyphen-joined syllables, as in KA-RA-O-KE, each with its place in the Thai line. */
export function thaiChunks(result: AnalyzeResult): RomanChunk[] {
  const length = result.normalized.length || 1;
  const out: (RomanChunk & { thai: boolean })[] = [];
  let lastWord: string[] = [];
  const push = (parts: string[], sizes: number[], start: number, end: number, thai = true) => {
    const total = sizes.reduce((a, b) => a + b, 0) || 1;
    let at = start;
    parts.forEach((text, i) => {
      const next = at + ((end - start) * sizes[i]) / total;
      out.push({ text, from: at / length, to: next / length, thai });
      at = next;
    });
  };
  for (const token of result.tokens) {
    if (token.type === 'thai') {
      let at = token.start;
      for (const word of token.words ?? []) {
        const end = Math.min(token.end, at + word.thai.length);
        const known = KARAOKE_WORDS[word.thai];
        const parts = known ?? word.syllables.map(karaokeSyllable).filter(Boolean);
        const sizes = parts.map((p, i) => (known ? 1 : word.syllables[i]?.thai?.length || p.length));
        push(parts.length ? parts : [plain(word.roman)], parts.length ? sizes : [1], at, end);
        lastWord = parts;
        at = end;
      }
    } else if (token.type === 'mai-yamok') {
      push(lastWord, lastWord.map(() => 1), token.start, token.end);
    } else if (token.type !== 'space' && token.output) {
      push([token.output.toUpperCase()], [1], token.start, token.end, false);
    }
  }
  return out.map((c, i) => {
    const next = out[i + 1];
    const joiner = !next ? '' : c.thai && next.thai ? '-' : ' ';
    return { text: c.text + joiner, from: c.from, to: c.to };
  });
}
