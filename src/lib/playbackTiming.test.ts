import { describe, expect, it } from 'vitest';
import { clampDelayMs, fineCorrection, localPosition, measurePlayback, transportPosition } from './playbackTiming';
import type { PlaybackState } from '@/types/karaoke';

const local: PlaybackState = {
  isPlaying: true,
  currentTime: 18.2,
  currentSongIndex: 0,
  lastUpdate: 10_000,
  songAt: { id: 'song-1', index: 0 },
};

describe('measurePlayback', () => {
  const pending = { clockId: 'clock', nonce: 'probe-1', sent: 100 };
  const reply = { from: 'clock', to: 'listener', nonce: 'probe-1', time: 18.5, playing: true, songId: 'song-1' };

  it('measures round trip time and estimates clock lead for the same playing song', () => {
    expect(measurePlayback(pending, reply, 180, local)).toEqual({
      clockId: 'clock', rttMs: 80, songId: 'song-1', leadMs: 340,
    });
  });

  it('reports RTT without comparing different or paused songs', () => {
    expect(measurePlayback(pending, { ...reply, songId: 'other' }, 180, local)?.leadMs).toBeNull();
    expect(measurePlayback(pending, { ...reply, playing: false }, 180, local)?.leadMs).toBeNull();
    expect(measurePlayback(pending, reply, 180, { ...local, isPlaying: false })?.leadMs).toBeNull();
  });

  it('rejects unrelated, stale, and implausible probe replies', () => {
    expect(measurePlayback(null, reply, 180, local)).toBeNull();
    expect(measurePlayback(pending, { ...reply, from: 'stranger' }, 180, local)).toBeNull();
    expect(measurePlayback(pending, { ...reply, nonce: 'old' }, 180, local)).toBeNull();
    expect(measurePlayback(pending, reply, 99, local)).toBeNull();
    expect(measurePlayback(pending, reply, 1700, local)).toBeNull();
  });
});

describe('local playback delay', () => {
  it('clamps delay to the supported range and rounds to milliseconds', () => {
    expect(clampDelayMs(-400)).toBe(-250);
    expect(clampDelayMs(1200)).toBe(1000);
    expect(clampDelayMs(25.6)).toBe(26);
    expect(clampDelayMs(Number.NaN)).toBe(0);
  });

  it('applies positive delay behind the room and negative delay ahead, within song bounds', () => {
    expect(localPosition(30, 250)).toBe(29.75);
    expect(localPosition(30, -250)).toBe(30.25);
    expect(localPosition(0.1, 250)).toBe(0);
    expect(localPosition(59.9, -250, 60)).toBe(60);
  });

  it('keeps local delay out of shared transport state', () => {
    expect(transportPosition(29.75, 30, 250)).toBe(30);
    expect(transportPosition(30, 30, 0)).toBe(30);
  });
});

describe('fineCorrection', () => {
  it('requires repeated same-direction drift after six seconds', () => {
    expect(fineCorrection(null, 80, 7000)).toBe(false);
    expect(fineCorrection(80, 90, 5999)).toBe(false);
    expect(fineCorrection(80, 90, 6000)).toBe(true);
    expect(fineCorrection(-80, 90, 7000)).toBe(false);
    expect(fineCorrection(80, 150, 7000)).toBe(false);
    expect(fineCorrection(80, 60, 7000)).toBe(false);
  });
});
