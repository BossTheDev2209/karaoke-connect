export interface KaraokeFilter { normal: boolean; vocalsRemoved: boolean }
type Store = Pick<Storage, 'getItem' | 'setItem'>;

const KEYS = { normal: 'karaoke_search_filter', vocalsRemoved: 'karaoke_search_filter_vocals_removed' } as const;

// Reached through functions: in some browsers even reading `window.localStorage` throws.
const browserStore: Store = {
  getItem: (key) => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
};

export function readKaraokeFilter(store: Store = browserStore): KaraokeFilter {
  try {
    return {
      normal: store.getItem(KEYS.normal) !== 'false',
      // Off by default: with the vocals removed, the original recording is the one to sing over.
      vocalsRemoved: store.getItem(KEYS.vocalsRemoved) === 'true',
    };
  } catch {
    return { normal: true, vocalsRemoved: false };
  }
}

export function writeKaraokeFilter(mode: keyof KaraokeFilter, on: boolean, store: Store = browserStore): void {
  try {
    store.setItem(KEYS[mode], String(on));
  } catch {
    // Search still works if storage is unavailable.
  }
}
