import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  bridge,
  bridgeFetch,
  desktopApp,
  videoNeedsCorrection,
  isTrackFinished,
  clampSemitones,
  interpolateBridgeTime,
  isTrackStalled,
  type BridgeStatus,
} from './audioBridge';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const status = (over: Partial<BridgeStatus> = {}): BridgeStatus => ({
  videoId: 'abc', timePos: 10, duration: 200, paused: false, idle: false, ended: false, ...over,
});

describe('videoNeedsCorrection', () => {
  it('ignores drift within the threshold', () => {
    expect(videoNeedsCorrection(10, 10.1)).toBe(false);
  });
  it('corrects drift beyond the threshold', () => {
    expect(videoNeedsCorrection(10, 10.2)).toBe(true);
  });
  it('never corrects when mpv time is unknown', () => {
    expect(videoNeedsCorrection(10, null)).toBe(false);
  });
});

describe('isTrackFinished', () => {
  it('is false when the video id differs', () => {
    expect(isTrackFinished(status({ ended: true, videoId: 'other' }), 'abc')).toBe(false);
  });
  it('is true when ended and the id matches', () => {
    expect(isTrackFinished(status({ ended: true }), 'abc')).toBe(true);
  });
  it('is false when not ended', () => {
    expect(isTrackFinished(status({ ended: false }), 'abc')).toBe(false);
  });
  it('is false when no track is expected', () => {
    expect(isTrackFinished(status({ ended: true }), null)).toBe(false);
  });
});

describe('clampSemitones', () => {
  it('clamps above the range', () => {
    expect(clampSemitones(9)).toBe(6);
  });
  it('clamps below the range after rounding', () => {
    expect(clampSemitones(-2.6)).toBe(-3);
    expect(clampSemitones(-9)).toBe(-6);
  });
});

describe('interpolateBridgeTime', () => {
  it('advances by elapsed seconds while playing', () => {
    expect(interpolateBridgeTime(10, false, 1000, 3500)).toBeCloseTo(12.5);
  });
  it('does not advance while paused', () => {
    expect(interpolateBridgeTime(10, true, 1000, 3500)).toBe(10);
  });
  it('stays null when there is no time', () => {
    expect(interpolateBridgeTime(null, false, 1000, 3500)).toBeNull();
  });
});

describe('isTrackStalled', () => {
  const base: BridgeStatus = { videoId: 'a', timePos: null, duration: null, paused: false, idle: true, ended: false };
  it('gives up on an idle mpv after 5 s', () => {
    expect(isTrackStalled(base, 'a', 4999)).toBe(false);
    expect(isTrackStalled(base, 'a', 5000)).toBe(true);
  });
  it('waits 20 s while still loading', () => {
    expect(isTrackStalled({ ...base, idle: false }, 'a', 19999)).toBe(false);
    expect(isTrackStalled({ ...base, idle: false }, 'a', 20000)).toBe(true);
  });
  it('never fires once the expected track has a position', () => {
    expect(isTrackStalled({ ...base, idle: false, timePos: 3 }, 'a', 60000)).toBe(false);
  });
  it('fires when mpv lost the track (respawned)', () => {
    expect(isTrackStalled({ ...base, videoId: null }, 'a', 5000)).toBe(true);
  });
});

describe('bridgeFetch inside the desktop app', () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  it('rejects without the desktop app, and never calls fetch', async () => {
    (globalThis as { window?: unknown }).window = {};
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(bridgeFetch('/health')).rejects.toThrow('audio bridge needs the desktop app');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('clamps pitch semitones before invoking', async () => {
    const invoke = vi.fn().mockResolvedValue({});
    (globalThis as { window?: unknown }).window = { __TAURI__: { core: { invoke } } };
    await bridge.pitch(9);
    expect(invoke).toHaveBeenCalledWith('bridge', { path: '/pitch', body: { semitones: 6 } });
  });

  it('asks for songs without vocals and plays the instrumental when told to', async () => {
    const invoke = vi.fn().mockResolvedValue({ songs: {}, modelProgress: null });
    (globalThis as { window?: unknown }).window = { __TAURI__: { core: { invoke } } };
    await bridge.vocals(['abc'], 12.5);
    expect(invoke).toHaveBeenLastCalledWith('bridge', { path: '/vocals', body: { videoIds: ['abc'], at: 12.5 } });
    await bridge.vocals(['abc'], NaN); // the app rejects anything that is not a number of seconds
    expect(invoke).toHaveBeenLastCalledWith('bridge', { path: '/vocals', body: { videoIds: ['abc'], at: 0 } });
    await bridge.play('abc', 3, false, 50, false, true);
    expect(invoke).toHaveBeenLastCalledWith('bridge', {
      path: '/play', body: { videoId: 'abc', start: 3, paused: false, volume: 50, muted: false, instrumental: true },
    });
  });

  it('desktopApp is undefined in a normal browser', () => {
    (globalThis as { window?: unknown }).window = {};
    expect(desktopApp()).toBeUndefined();
  });

  it('routes POST through the Tauri bridge command instead of fetch', async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true });
    (globalThis as { window?: unknown }).window = { __TAURI__: { core: { invoke } } };
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(bridgeFetch('/pause', { paused: true })).resolves.toEqual({ ok: true });
    expect(invoke).toHaveBeenCalledWith('bridge', { path: '/pause', body: { paused: true } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends body null for GET requests through the Tauri bridge', async () => {
    const invoke = vi.fn().mockResolvedValue({ paused: false });
    (globalThis as { window?: unknown }).window = { __TAURI__: { core: { invoke } } };
    await bridgeFetch('/status');
    expect(invoke).toHaveBeenCalledWith('bridge', { path: '/status', body: null });
  });
});
