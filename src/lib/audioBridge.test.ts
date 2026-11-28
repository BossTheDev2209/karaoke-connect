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

describe('bridgeFetch', () => {
  it('sends GET when no body is given', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const out = await bridgeFetch<{ ok: boolean }>('/health');
    expect(out).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit | undefined];
    expect(url).toBe('http://127.0.0.1:8765/health');
    expect(init?.method ?? 'GET').toBe('GET');
  });

  it('sends POST JSON with the content-type header when a body is given', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await bridgeFetch('/seek', { time: 5 });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe('POST');
    expect(init.body).toBe(JSON.stringify({ time: 5 }));
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/json');
  });

  it('throws with the path and status on a non-ok response', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('boom', { status: 500 })));
    await expect(bridgeFetch('/play', {})).rejects.toThrow('bridge /play: HTTP 500');
  });

  it('rejects when fetch never settles within the timeout', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      }),
    ));
    await expect(bridgeFetch('/status', undefined, 20)).rejects.toThrow();
  });
});

describe('bridge.pitch', () => {
  it('clamps semitones before sending', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await bridge.pitch(9);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ semitones: 6 });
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
