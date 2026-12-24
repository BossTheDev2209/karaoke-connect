import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CachedLyrics,
  clearLyricsCache,
  LYRICS_CACHE_MAX,
  LYRICS_CACHE_TTL_MS,
  LYRICS_NOT_FOUND_TTL_MS,
  answers,
  readLyricsCache,
  writeLyricsCache,
} from './lyricsCache';

const NOW = 1_700_000_000_000;
const DAY = 24 * 3600 * 1000;
const INDEX_KEY = 'kc:lyrics:v1:index';
const entryKey = (videoId: string) => `kc:lyrics:v1:${videoId}`;

const createStorage = () => {
  const data = new Map<string, string>();
  const storage = {
    failNextSets: 0,
    failName: 'QuotaExceededError',
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => {
      data.delete(key);
    },
    setItem: (key: string, value: string) => {
      // Only entry writes fail, so the index write during eviction does not consume a failure.
      if (key !== INDEX_KEY && storage.failNextSets > 0) {
        storage.failNextSets -= 1;
        throw { name: storage.failName };
      }
      data.set(key, value);
    },
  };
  return storage;
};

type TestStorage = ReturnType<typeof createStorage>;
const asStorage = (storage: TestStorage) => storage as unknown as Storage;

const lyrics = (savedAt: number, overrides: Partial<CachedLyrics> = {}): CachedLyrics => ({
  syncedLyrics: '[00:01.00] hello',
  plainLyrics: 'hello',
  source: 'lrclib',
  savedAt,
  ...overrides,
});

const indexOf = (storage: TestStorage): string[] => JSON.parse(storage.getItem(INDEX_KEY) ?? '[]');

describe('lyricsCache', () => {
  let storage: TestStorage;
  let store: Storage;

  beforeEach(() => {
    storage = createStorage();
    store = asStorage(storage);
  });

  it('round trips a cached entry', () => {
    const value = lyrics(NOW, { override: { provider: 'genius', query: { title: 'Song', artist: 'Artist' } } });

    writeLyricsCache('vid1', value, store);

    expect(readLyricsCache('vid1', NOW, store)).toEqual({ ...value, v: 5 });
  });

  it('expires an entry older than the TTL and removes it', () => {
    writeLyricsCache('vid1', lyrics(NOW), store);

    expect(readLyricsCache('vid1', NOW + LYRICS_CACHE_TTL_MS, store)).not.toBeNull();
    expect(readLyricsCache('vid1', NOW + LYRICS_CACHE_TTL_MS + 1, store)).toBeNull();
    expect(storage.getItem(entryKey('vid1'))).toBeNull();
    expect(indexOf(storage)).toEqual([]);
  });

  it('expires not-found entries after one day but keeps found entries for the full TTL', () => {
    writeLyricsCache('missing', lyrics(NOW, { syncedLyrics: null, plainLyrics: null, source: null }), store);
    writeLyricsCache('found', lyrics(NOW), store);

    expect(readLyricsCache('missing', NOW + LYRICS_NOT_FOUND_TTL_MS + 1, store)).toBeNull();
    expect(readLyricsCache('found', NOW + 2 * DAY, store)).not.toBeNull();
  });

  it('evicts the oldest entries once past LYRICS_CACHE_MAX', () => {
    for (let i = 0; i <= LYRICS_CACHE_MAX; i++) {
      writeLyricsCache(`v${i}`, lyrics(NOW), store);
    }

    expect(storage.getItem(entryKey('v0'))).toBeNull();
    expect(storage.getItem(entryKey('v1'))).not.toBeNull();
    expect(storage.getItem(entryKey(`v${LYRICS_CACHE_MAX}`))).not.toBeNull();
    expect(indexOf(storage)).toHaveLength(LYRICS_CACHE_MAX);
  });

  it('moves an entry to the newest end of the index when read', () => {
    for (let i = 0; i < LYRICS_CACHE_MAX; i++) {
      writeLyricsCache(`v${i}`, lyrics(NOW), store);
    }
    expect(readLyricsCache('v0', NOW, store)).not.toBeNull();

    writeLyricsCache('new', lyrics(NOW), store);

    expect(storage.getItem(entryKey('v0'))).not.toBeNull();
    expect(storage.getItem(entryKey('v1'))).toBeNull();
  });

  it('dedupes the index when the same video is written twice', () => {
    writeLyricsCache('vid1', lyrics(NOW), store);
    writeLyricsCache('vid2', lyrics(NOW), store);
    writeLyricsCache('vid1', lyrics(NOW, { source: 'genius' }), store);

    expect(indexOf(storage)).toEqual(['vid2', 'vid1']);
  });

  it('returns null for corrupt JSON or a wrong shape without throwing', () => {
    storage.setItem(entryKey('bad'), '{not json');
    storage.setItem(entryKey('shape'), JSON.stringify({ syncedLyrics: 5, savedAt: NOW }));

    expect(() => readLyricsCache('bad', NOW, store)).not.toThrow();
    expect(readLyricsCache('bad', NOW, store)).toBeNull();
    expect(readLyricsCache('shape', NOW, store)).toBeNull();
  });

  it('evicts 20 oldest entries and retries once on a quota error', () => {
    for (let i = 0; i < 30; i++) {
      writeLyricsCache(`v${i}`, lyrics(NOW), store);
    }
    storage.failNextSets = 1;

    writeLyricsCache('fresh', lyrics(NOW), store);

    expect(storage.getItem(entryKey('fresh'))).not.toBeNull();
    expect(storage.getItem(entryKey('v0'))).toBeNull();
    expect(storage.getItem(entryKey('v19'))).toBeNull();
    expect(storage.getItem(entryKey('v20'))).not.toBeNull();
  });

  it('treats the Firefox NS_ERROR_DOM_QUOTA_REACHED name as a quota error', () => {
    for (let i = 0; i < 30; i++) {
      writeLyricsCache(`v${i}`, lyrics(NOW), store);
    }
    storage.failName = 'NS_ERROR_DOM_QUOTA_REACHED';
    storage.failNextSets = 1;

    writeLyricsCache('fresh', lyrics(NOW), store);

    expect(storage.getItem(entryKey('fresh'))).not.toBeNull();
    expect(storage.getItem(entryKey('v0'))).toBeNull();
  });

  it('gives up silently when the quota error persists after the retry', () => {
    for (let i = 0; i < 30; i++) {
      writeLyricsCache(`v${i}`, lyrics(NOW), store);
    }
    storage.failNextSets = 2;

    expect(() => writeLyricsCache('fresh', lyrics(NOW), store)).not.toThrow();
    expect(storage.getItem(entryKey('fresh'))).toBeNull();
  });

  it('removes the entry and its index slot on clear', () => {
    writeLyricsCache('vida', lyrics(NOW), store);
    writeLyricsCache('vidb', lyrics(NOW), store);

    clearLyricsCache('vida', store);

    expect(readLyricsCache('vida', NOW, store)).toBeNull();
    expect(readLyricsCache('vidb', NOW, store)).not.toBeNull();
    expect(indexOf(storage)).toEqual(['vidb']);
  });

  it('no-ops when no storage is available', () => {
    vi.stubGlobal('localStorage', undefined);

    try {
      expect(() => {
        writeLyricsCache('vid1', lyrics(NOW));
        expect(readLyricsCache('vid1', NOW)).toBeNull();
        clearLyricsCache('vid1');
      }).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('word timing upgrade', () => {
  const put = (s: TestStorage, value: object) => s.setItem(entryKey('a'), JSON.stringify(value));
  it('drops an old line-only entry so it is looked up again', () => {
    const s = createStorage();
    put(s, lyrics(NOW));
    expect(readLyricsCache('a', NOW, asStorage(s))).toBeNull();
  });
  it('keeps old entries that have word timing or were picked by hand', () => {
    const s = createStorage();
    put(s, lyrics(NOW, { syncedLyrics: '[00:01.00]<00:01.00>hi' }));
    expect(readLyricsCache('a', NOW, asStorage(s))).not.toBeNull();
    put(s, lyrics(NOW, { override: { provider: 'lrclib' } }));
    expect(readLyricsCache('a', NOW, asStorage(s))).not.toBeNull();
  });
  it('keeps a provisional entry for one day only', () => {
    const s = createStorage();
    writeLyricsCache('a', lyrics(NOW, { provisional: true }), asStorage(s));
    expect(readLyricsCache('a', NOW + DAY - 1, asStorage(s))).not.toBeNull();
    expect(readLyricsCache('a', NOW + DAY + 1, asStorage(s))).toBeNull();
  });
});

describe('answers', () => {
  it('takes any entry without a choice, only its own with one', () => {
    expect(answers(lyrics(NOW), undefined)).toBe(true);
    expect(answers(lyrics(NOW, { pick: 5 }), undefined)).toBe(true);
    expect(answers(lyrics(NOW), 5)).toBe(false);
    expect(answers(lyrics(NOW, { pick: 4 }), 5)).toBe(false);
    expect(answers(lyrics(NOW, { pick: 5 }), 5)).toBe(true);
  });
});

describe('entries from before singers were named', () => {
  it('asks LyricsPlus again once, and leaves other sources and hand-made choices alone', () => {
    const storage = createStorage();
    const store = asStorage(storage);
    const old = (id: string, over: object) => {
      storage.setItem(entryKey(id), JSON.stringify({ ...lyrics(NOW, { syncedLyrics: '[00:01.00]<00:01.00>a' }), v: 3, ...over }));
      return readLyricsCache(id, NOW, store);
    };
    expect(old('a', { source: 'lyricsplus' })).toBeNull();
    expect(old('a2', { source: 'lyricsplus', v: 4 })).toBeNull();
    expect(old('b', { source: 'lyricsplus', v: 4, syncedLyrics: '[v:1]\n[00:01.00]<00:01.00>a' })).not.toBeNull();
    expect(old('b2', { source: 'lyricsplus', v: 5 })).not.toBeNull();
    expect(old('c', { source: 'lrcmux' })).not.toBeNull();
    expect(old('d', { source: 'lyricsplus', override: { provider: 'lyricsplus' } })).not.toBeNull();
  });
});
