import { describe, expect, it } from 'vitest';
import { detectLang, strings } from './i18n';
import { en, th } from './strings';
import { PRIVACY } from './privacyText';
import { vocalsLabel } from './vocals';

const shape = (value: unknown, path = ''): string[] =>
  value && typeof value === 'object'
    ? Object.entries(value).flatMap(([key, inner]) => shape(inner, `${path}.${key}`)).sort()
    : [`${path}:${typeof value}`];

describe('dictionary', () => {
  it('has the same words in both languages', () => {
    expect(shape(th)).toEqual(shape(en));
  });

  it('has the same privacy policy in both languages', () => {
    expect(shape(PRIVACY.th)).toEqual(shape(PRIVACY.en));
    const urls = (lang: 'en' | 'th') => PRIVACY[lang].sections.flatMap((s) => (s.links ?? []).map(([, url]) => url));
    expect(urls('th')).toEqual(urls('en'));
  });

  it('counts in each language', () => {
    expect([en.songs(1), en.songs(2), th.songs(1200)]).toEqual(['1 song', '2 songs', '1,200 เพลง']);
  });

  it('writes Thai dates with the Gregorian year', () => {
    expect(th.playlist.updated(1, Date.UTC(2026, 11, 22, 12))).not.toContain('2569');
  });

  it('is English in tests, whatever the machine speaks', () => {
    expect(strings()).toBe(en);
    expect(vocalsLabel({ id: 'a', videoId: 'a', title: 'x', artist: 'y', thumbnail: '', duration: '', addedBy: '' }, null)).toBeNull();
  });
});

describe('detectLang', () => {
  it('keeps the stored choice', () => {
    expect(detectLang('en', ['th-TH'])).toBe('en');
    expect(detectLang('th', ['en-US'])).toBe('th');
  });

  it('follows the first browser language otherwise', () => {
    expect(detectLang(null, ['th-TH', 'en'])).toBe('th');
    expect(detectLang('fr', ['th'])).toBe('th');
    expect(detectLang(null, ['en-US', 'th'])).toBe('en');
    expect(detectLang(null, [])).toBe('en');
  });
});
