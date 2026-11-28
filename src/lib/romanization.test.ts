import { describe, it, expect } from 'vitest';
import {
  unwrapDefault,
  detectSongLanguage,
  romanizeKorean,
  splitLrcLine,
  romanizeLrc,
  getRomanizationStatus,
  getRomanizationError,
  isGzip,
} from './romanization';

describe('unwrapDefault', () => {
  class A {}
  it('returns the class for a plain ESM default', () => {
    expect(unwrapDefault(A)).toBe(A);
  });
  it('unwraps one CJS .default layer', () => {
    expect(unwrapDefault({ default: A })).toBe(A);
  });
  it('unwraps a double .default layer from Vite pre-bundling', () => {
    expect(unwrapDefault({ default: { default: A } })).toBe(A);
  });
});

describe('detectSongLanguage', () => {
  it('treats a Kanji-only line as Japanese when another line has kana', () => {
    expect(detectSongLanguage(['夜に駆ける', '沈む'])).toBe('japanese');
  });
  it('treats Han-only songs as Chinese', () => {
    expect(detectSongLanguage(['我爱你', '月亮代表我的心'])).toBe('chinese');
  });
  it('detects Korean', () => {
    expect(detectSongLanguage(['사랑해'])).toBe('korean');
  });
  it('returns null for Latin/Thai', () => {
    expect(detectSongLanguage(['hello', 'สวัสดี'])).toBeNull();
  });
});

describe('romanizeKorean', () => {
  it('romanizes a simple syllable string', () => {
    expect(romanizeKorean('사랑')).toBe('sarang');
  });
});

describe('splitLrcLine', () => {
  it('splits timestamp and text', () => {
    expect(splitLrcLine('[01:02.34]夜に駆ける')).toEqual({ tag: '[01:02.34]', text: '夜に駆ける' });
  });
  it('returns null tag for metadata/plain lines', () => {
    expect(splitLrcLine('plain line')).toEqual({ tag: null, text: 'plain line' });
  });
});

describe('romanizeLrc', () => {
  it('keeps timestamps and converts only CJK text', async () => {
    const out = await romanizeLrc('[00:01.00]사랑\n[00:02.00]hello', async () => 'X');
    expect(out).toBe('[00:01.00]X\n[00:02.00]hello');
  });
  it('keeps multiple tags on one line', async () => {
    const out = await romanizeLrc('[00:01.00][00:05.00]사랑', async () => 'X');
    expect(out).toBe('[00:01.00][00:05.00]X');
  });
});

describe('status', () => {
  it('starts idle with no error', () => {
    expect(getRomanizationStatus()).toBe('idle');
    expect(getRomanizationError()).toBeNull();
  });
});

describe('isGzip', () => {
  it('detects gzip magic bytes', () => {
    expect(isGzip(new Uint8Array([0x1f, 0x8b, 8]))).toBe(true);
    expect(isGzip(new Uint8Array([36, 5, 0, 0]))).toBe(false);
    expect(isGzip(new Uint8Array([]))).toBe(false);
  });
});
