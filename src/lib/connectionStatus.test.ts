import { describe, it, expect } from 'vitest';
import { connectionStatus } from './connectionStatus';

describe('connectionStatus', () => {
  it('reports a live state when connected', () => {
    expect(connectionStatus(true)).toEqual({ label: 'live', tone: 'ok' });
  });

  it('reports a reconnecting state when disconnected', () => {
    expect(connectionStatus(false)).toEqual({ label: 'reconnecting', tone: 'bad' });
  });
});
