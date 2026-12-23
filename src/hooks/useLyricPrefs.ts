import { useSyncExternalStore } from 'react';
import { resolveView, storedView, viewKey, type LyricGroup, type LyricView } from '@/lib/lyricViews';

export type { LyricGroup };

const listeners = new Set<() => void>();
// Kept in memory too, so the choice still works when storage is blocked.
const memory: Partial<Record<LyricGroup, LyricView>> = {};

const read = (group: LyricGroup): LyricView => {
  let stored: LyricView | null = null;
  try {
    stored = storedView(group, (key) => localStorage.getItem(key));
  } catch { /* storage blocked */ }
  return resolveView(stored ?? memory[group] ?? null, group);
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
};

const setLyricView = (group: LyricGroup, view: LyricView) => {
  memory[group] = view;
  try { localStorage.setItem(viewKey(group), view); } catch { /* storage blocked */ }
  listeners.forEach((l) => l());
};

/** Lyric display choice of this device for one group of songs, live in every component that reads it. */
export const useLyricPrefs = (group: LyricGroup) => ({
  view: useSyncExternalStore(subscribe, () => read(group), () => resolveView(null, group)),
  setView: (view: LyricView) => setLyricView(group, view),
});
