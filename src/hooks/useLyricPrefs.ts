import { useSyncExternalStore } from 'react';
import type { LyricView } from '@/lib/lyricViews';

const KEY = 'kc:lyric-view';
const listeners = new Set<() => void>();
// Kept in memory too, so the choice still works when storage is blocked.
let memory: LyricView | null = null;

const read = (): LyricView | null => {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'original' || v === 'both' || v === 'romanized' ? v : memory;
  } catch {
    return memory;
  }
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
};

export const setLyricView = (view: LyricView) => {
  memory = view;
  try { localStorage.setItem(KEY, view); } catch { /* storage blocked */ }
  listeners.forEach((l) => l());
};

/** Lyric display choices of this device, live in every component that reads them. */
export const useLyricPrefs = () => ({ view: useSyncExternalStore(subscribe, read, () => null), setView: setLyricView });
