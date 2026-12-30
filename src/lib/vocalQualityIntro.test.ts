import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('only offers quality on the first enable with a choice, including after reload', async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) });
  const intro = await import('./vocalQualityIntro');
  expect(intro.shouldShowVocalQuality(true, 4)).toBe(false);
  expect(intro.shouldShowVocalQuality(false, 1)).toBe(false);
  expect(intro.shouldShowVocalQuality(false, 4)).toBe(true);
  intro.markVocalQualityShown();
  vi.resetModules();
  expect((await import('./vocalQualityIntro')).shouldShowVocalQuality(false, 4)).toBe(false);
});

it('remembers dismissal for the session if storage is blocked', async () => {
  vi.stubGlobal('localStorage', undefined);
  const intro = await import('./vocalQualityIntro');
  expect(intro.shouldShowVocalQuality(false, 2)).toBe(true);
  intro.markVocalQualityShown();
  expect(intro.shouldShowVocalQuality(false, 2)).toBe(false);
});
