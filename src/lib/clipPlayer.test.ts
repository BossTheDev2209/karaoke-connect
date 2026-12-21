import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/audioBridge', () => ({ bridge: { video: vi.fn() } }));
import { bridge } from '@/lib/audioBridge';
import { clipSync, createClipPlayer, CLIP_STATE } from '@/lib/clipPlayer';

describe('clipSync', () => {
  it('leaves a clip alone while a seek runs', () => expect(clipSync(0, 30, true, 4)).toEqual({ rate: 1 }));
  it('seeks to where the sound will be when far off', () => expect(clipSync(0, 30, false, 4)).toEqual({ seek: 34, rate: 1 }));
  it('never seeks before zero', () => expect(clipSync(5, 1, false, 0).seek).toBe(1));
  it('nudges the speed for a small drift', () => {
    expect(clipSync(10, 10.5, false, 0).rate).toBe(1.08);
    expect(clipSync(10.5, 10, false, 0).rate).toBe(0.92);
  });
  it('keeps normal speed when in sync', () => expect(clipSync(10, 10.05, false, 0)).toEqual({ rate: 1 }));
});

class FakeVideo extends EventTarget {
  currentTime = 0; playbackRate = 1; readyState = 0; duration = NaN; src = ''; poster = ''; className = '';
  muted = false; playsInline = false; preload = ''; disablePictureInPicture = false;
  play = vi.fn(() => Promise.resolve()); pause = vi.fn(); load = vi.fn(); remove = vi.fn();
  setAttribute = vi.fn();
  removeAttribute(n: string) { if (n === 'src') this.src = ''; }
}
let n = 0; // the address cache is shared, so each test gets its own clip
const make = (events = {}) => {
  const v = new FakeVideo();
  let t = 0;
  const p = createClipPlayer(v as unknown as HTMLVideoElement, `abc${++n}`, events, () => t);
  return { v, p, tick: (ms: number) => { t += ms; } };
};
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('createClipPlayer', () => {
  beforeEach(() => { vi.mocked(bridge.video).mockReset(); });

  it('is ready and playing at once, before any address arrives', async () => {
    vi.mocked(bridge.video).mockReturnValue(new Promise(() => {}));
    const onReady = vi.fn(); const onStateChange = vi.fn();
    const { v } = make({ onReady, onStateChange });
    await flush();
    expect(onReady).toHaveBeenCalled();
    expect(onStateChange).toHaveBeenCalledWith({ data: CLIP_STATE.PLAYING });
    expect(v.poster).toContain('/vi/abc');
  });

  it('keeps the thumbnail and stays quiet when the address cannot be had', async () => {
    vi.mocked(bridge.video).mockRejectedValue(new Error('no'));
    const onStateChange = vi.fn();
    const { v } = make({ onStateChange });
    await flush();
    expect(v.src).toBe('');
    expect(onStateChange).toHaveBeenCalledTimes(1);
  });

  it('plays the address from where the sound is', async () => {
    vi.mocked(bridge.video).mockResolvedValue({ url: 'https://x.googlevideo.com/a', width: 1920, height: 1080 });
    const { v, p } = make();
    p.follow(42);
    await flush();
    expect(v.src).toBe('https://x.googlevideo.com/a');
    expect(v.currentTime).toBe(42);
  });

  it('does not seek again while a seek runs, and lands ahead by what the last seek cost', async () => {
    vi.mocked(bridge.video).mockResolvedValue({ url: 'https://x.googlevideo.com/a', width: 1, height: 1 });
    const { v, p, tick } = make();
    await flush();
    v.readyState = 4;
    v.dispatchEvent(new Event('seeking')); tick(4000); v.dispatchEvent(new Event('seeked'));
    v.currentTime = 0;
    p.follow(60);
    expect(v.currentTime).toBe(64);
    v.dispatchEvent(new Event('seeking'));
    p.follow(70);
    expect(v.currentTime).toBe(64);
  });

  it('lands on the spot while paused, where the sound does not move on', async () => {
    vi.mocked(bridge.video).mockResolvedValue({ url: 'https://x.googlevideo.com/a', width: 1, height: 1 });
    const { v, p, tick } = make();
    await flush();
    v.readyState = 4;
    v.dispatchEvent(new Event('seeking')); tick(4000); v.dispatchEvent(new Event('seeked'));
    p.pauseVideo();
    p.follow(60);
    expect(v.currentTime).toBe(60);
  });

  it('asks for a fresh address once after an error, and drops to 720p after three stalls', async () => {
    vi.mocked(bridge.video).mockResolvedValue({ url: 'https://x.googlevideo.com/a', width: 1, height: 1 });
    const { v } = make();
    await flush();
    v.dispatchEvent(new Event('error')); v.dispatchEvent(new Event('error'));
    await flush();
    expect(vi.mocked(bridge.video).mock.calls.filter((c) => c[2] === true)).toHaveLength(1);
    v.dispatchEvent(new Event('seeking'));
    for (let i = 0; i < 3; i++) v.dispatchEvent(new Event('waiting')); // while seeking: not counted
    await flush();
    expect(vi.mocked(bridge.video).mock.calls.some((c) => c[1] === 720)).toBe(false);
    v.dispatchEvent(new Event('seeked'));
    for (let i = 0; i < 3; i++) v.dispatchEvent(new Event('waiting'));
    await flush();
    expect(vi.mocked(bridge.video).mock.calls.some((c) => c[1] === 720)).toBe(true);
  });
});
