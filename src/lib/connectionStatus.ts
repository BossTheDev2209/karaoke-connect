export type ConnectionTone = 'ok' | 'bad';

// Pair status with a word, never color alone (WCAG 1.4.1).
/** `label` is a key of the dictionary's `room` words. */
export function connectionStatus(isConnected: boolean): { label: 'live' | 'reconnecting'; tone: ConnectionTone } {
  return isConnected ? { label: 'live', tone: 'ok' } : { label: 'reconnecting', tone: 'bad' };
}
