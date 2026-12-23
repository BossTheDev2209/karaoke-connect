import { useSyncExternalStore } from 'react';

// Whether this device shows the "added / removed / playing now" messages. Errors do not ask.
const KEY = 'kc:queue-popups';
const listeners = new Set<() => void>();
// Kept in memory too, so the choice still works when storage is blocked.
let memory = true;

export const queuePopupsOn = (): boolean => {
  try {
    const v = localStorage.getItem(KEY);
    return v === null ? memory : v !== 'off';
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

export const setQueuePopups = (on: boolean) => {
  memory = on;
  try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch { /* storage blocked */ }
  listeners.forEach((l) => l());
};

export const useQueuePopups = () => ({ on: useSyncExternalStore(subscribe, queuePopupsOn, () => true), setOn: setQueuePopups });
