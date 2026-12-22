import { describe, expect, it } from 'vitest';
import { analyze } from 'thai-rtgs';
import { thaiChunks } from './thaiRoman';

const read = (thai: string) => thaiChunks(analyze(thai)).map((c) => c.text).join('');

describe('thaiChunks', () => {
  it('writes a line the way karaoke videos do', () => {
    expect(read('คาราโอเกะเพลงนี้ มันมีความหลัง')).toBe('KA-RA-O-KE-PLENG-NEE-MAN-MEE-KWAM-LANG');
  });
  it.each([
    ['ใจ', 'JAI'], ['ชีวิต', 'CHEE-WIT'], ['รู้', 'ROO'], ['รอ', 'ROR'], ['ร้อง', 'RONG'], ['เธอ', 'TER'],
    ['เลย', 'LOEI'], ['แล้ว', 'LAEW'], ['สวย', 'SUAY'], ['น้อย', 'NOI'], ['อยู่', 'YOO'], ['ก็', 'KOR'],
  ])('%s is %s', (thai, roman) => expect(read(thai)).toBe(roman));
  it('repeats the word before ๆ', () => expect(read('มากๆ')).toBe('MAK-MAK'));
  it('keeps other scripts as separate words', () => expect(read('รัก you')).toBe('RAK YOU'));
  it('places every chunk in order inside the line', () => {
    const chunks = thaiChunks(analyze('ความรักของเรา ๆ'));
    chunks.forEach((c, i) => {
      expect(c.to).toBeGreaterThan(c.from);
      expect(c.from).toBeGreaterThanOrEqual(chunks[i - 1]?.to - 1e-9 || 0);
    });
    expect(chunks[chunks.length - 1].to).toBeLessThanOrEqual(1);
  });
});
