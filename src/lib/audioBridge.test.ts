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
  bridgeActive,
  type BridgeStatus,
  appReason,
  parseSpeakerMode,
  soundArgs,
} from './audioBridge';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const status = (over: Partial<BridgeStatus> = {}): BridgeStatus => ({
  videoId: 'abc', timePos: 10, duration: 200, paused: false, idle: false, ended: false, ...over,
});

describe('appReason', () => {
  it('passes on a sentence from the app', () => {
    const why = 'YouTube is limiting requests from this PC. Trying again in 2 min.';
    expect(appReason(why)).toBe(why);
  });
  it('ignores technical errors', () => {
    for (const e of ['mpv: loading failed', 'mpv IPC failed after respawn: x', 'invalid YouTube video id', new Error('Boom.'), undefined]) {
      expect(appReason(e)).toBeUndefined();
    }
  });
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

describe('bridge request bodies', () => {
  const calls = (value: unknown = {}) => {
    const invoke = vi.fn().mockResolvedValue(value);
    (globalThis as { window?: unknown }).window = { __TAURI__: { core: { invoke } } };
    return invoke;
  };
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  it('sends /play exactly as before when bit-perfect is not given', async () => {
    const invoke = calls();
    await bridge.play('abc', 3, false, 50, false, true);
    expect(invoke).toHaveBeenLastCalledWith('bridge', {
      path: '/play', body: { videoId: 'abc', start: 3, paused: false, volume: 50, muted: false, instrumental: true },
    });
    expect(Object.keys((invoke.mock.calls[0][1] as { body: object }).body)).not.toContain('exclusive');
  });

  it('sends exclusive only when it is given, false included', async () => {
    const invoke = calls();
    await bridge.play('abc', 0, false, 100, false, false, false);
    expect((invoke.mock.calls[0][1] as { body: object }).body).toHaveProperty('exclusive', false);
    await bridge.play('abc', 0, false, 100, false, false, true);
    expect((invoke.mock.calls[1][1] as { body: object }).body).toHaveProperty('exclusive', true);
  });

  it('gives an app without speaker support the old /play body', async () => {
    const invoke = calls();
    const sound = soundArgs({ speakers: [], dolby: false }, 'surround', true);
    await bridge.play('abc', 0, false, 100, false, false, true, sound);
    expect((invoke.mock.calls[0][1] as { body: object }).body).toEqual({ videoId: 'abc', start: 0, paused: false, volume: 100, muted: false, instrumental: false, exclusive: true });
  });

  it('sends speakers and dolby when offered, and leaves dolby out of the retry and of stereo', async () => {
    const offered = { speakers: ['stereo', 'fill', 'surround'] as const, dolby: true };
    const f = { ...offered, speakers: [...offered.speakers] };
    expect(soundArgs(f, 'fill', true)).toEqual({ speakers: 'fill', dolby: true });
    expect(soundArgs(f, 'fill', true, true)).toEqual({ speakers: 'fill' });
    expect(soundArgs(f, 'stereo', true)).toEqual({ speakers: 'stereo' });
    const invoke = calls();
    await bridge.play('abc', 0, false, 100, false, false, false, soundArgs(f, 'surround', true));
    expect((invoke.mock.calls[0][1] as { body: object }).body).toMatchObject({ speakers: 'surround', dolby: true });
    await bridge.speakerTest('fill', false, true);
    expect(invoke).toHaveBeenLastCalledWith('bridge', { path: '/speakertest', body: { speakers: 'fill', dolby: false, exclusive: true } });
  });

  it('reads a stored speaker mode it does not know as stereo', () => {
    expect(parseSpeakerMode('surround')).toBe('surround');
    for (const junk of [null, '', '7.1', 'true', 'Fill']) expect(parseSpeakerMode(junk)).toBe('stereo');
  });

  it('sends /vocals exactly as before when no options are given', async () => {
    const invoke = calls({ songs: {}, modelProgress: null });
    await bridge.vocals(['abc']);
    expect(invoke).toHaveBeenLastCalledWith('bridge', { path: '/vocals', body: { videoIds: ['abc'], at: 0 } });
    expect((invoke.mock.calls[0][1] as { body: object }).body).not.toHaveProperty('enabled');
    expect((invoke.mock.calls[0][1] as { body: object }).body).not.toHaveProperty('quality');
  });

  it('sends enabled and quality with /vocals when given', async () => {
    const invoke = calls({ songs: {}, modelProgress: null });
    await bridge.vocals(['abc'], 1, { enabled: false });
    expect(invoke).toHaveBeenLastCalledWith('bridge', { path: '/vocals', body: { videoIds: ['abc'], at: 1, enabled: false } });
    await bridge.vocals([], 0, { enabled: true, quality: 'best' });
    expect(invoke).toHaveBeenLastCalledWith('bridge', { path: '/vocals', body: { videoIds: [], at: 0, enabled: true, quality: 'best' } });
  });

  it('asks /health for the features and /video for a clip address', async () => {
    const invoke = calls({ ok: true, exclusiveToggle: true });
    await expect(bridge.health()).resolves.toEqual({ ok: true, exclusiveToggle: true });
    expect(invoke).toHaveBeenLastCalledWith('bridge', { path: '/health', body: null });
    await bridge.video('abc');
    expect(invoke).toHaveBeenLastCalledWith('bridge', { path: '/video', body: { videoId: 'abc' } });
    await bridge.video('abc', 720, true);
    expect(invoke).toHaveBeenLastCalledWith('bridge', { path: '/video', body: { videoId: 'abc', maxHeight: 720, fresh: true } });
  });
});

describe('bridgeActive', () => {
  const old = {};
  const next = { exclusiveToggle: true, vocals: true, video: false } as const;
  it('is false without a connected app', () => {
    expect(bridgeActive(false, true, true, next)).toBe(false);
  });
  it('follows bit-perfect alone for an app that predates the switch', () => {
    expect(bridgeActive(true, true, false, old)).toBe(true);
    expect(bridgeActive(true, false, true, old)).toBe(false);
  });
  it('plays through the app when bit-perfect or vocals (if supported) want it', () => {
    expect(bridgeActive(true, false, false, next)).toBe(false);
    expect(bridgeActive(true, true, false, next)).toBe(true);
    expect(bridgeActive(true, false, true, next)).toBe(true);
    expect(bridgeActive(true, false, true, { exclusiveToggle: true, vocals: false })).toBe(false);
    expect(bridgeActive(true, false, false, { exclusiveToggle: true, video: true })).toBe(true);
  });
});
