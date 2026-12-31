import { describe, expect, it } from 'vitest';
import { preparationMs, cueTime, estimateLead, guestLeadMs, fineCorrection, localPosition, measurePlayback, transportPosition } from './playbackTiming';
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
  it('uses recent typical RTT and ignores spikes and small fluctuations', () => {
    expect(estimateLead([])).toBe(150);
    expect(estimateLead([80, 78, 800, 81, 85])).toBe(120);
    expect(estimateLead([100, 100, 110], 120)).toBe(120);
    expect(estimateLead([200, 200, 210], 120)).toBe(180);
    expect(estimateLead([999, 999, 999])).toBe(350);
  });

  it('preserves calibration relative to the estimate and keeps the room clock unchanged', () => {
    expect(guestLeadMs(120, null)).toBe(120);
    expect(guestLeadMs(120, 'bad')).toBe(120);
    expect(guestLeadMs(120, 'off')).toBe(0);
    expect(guestLeadMs(120, '30')).toBe(150);
    expect(guestLeadMs(180, '30')).toBe(210);
    expect(localPosition(30, -guestLeadMs(120, '30'))).toBe(30.15);
    expect(transportPosition(30.15, 30, -150)).toBe(30);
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

describe('guest lyric preparation', () => {
  it('advances visual cues independently of the network lead, leaving the host and disabled mode alone', () => {
    const guest = localPosition(30, -120);
    expect(cueTime(guest, -120, preparationMs(null))).toBeCloseTo(30.27);
    expect(cueTime(guest, -120, preparationMs('0'))).toBe(guest);
    expect(cueTime(30, 0, 150)).toBe(30);
    expect(transportPosition(guest, 30, -120)).toBe(30);
  });

  it('keeps saved adjustments within the slider range', () => {
    expect(preparationMs('invalid')).toBe(150);
    expect(preparationMs('900')).toBe(400);
    expect(preparationMs('-20')).toBe(0);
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
