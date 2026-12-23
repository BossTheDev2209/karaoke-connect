import { beforeEach, describe, expect, it } from 'vitest';
import { bridgeHistory, buildLog, clearBridgeHistory, noteBridgeError, noteBridgeLost, redact, type LogInfo } from './debugLog';

const info: LogInfo = {
  at: 0, build: '/assets/index-abc.js', app: true, role: 'player',
  screen: { width: 1280, height: 800, hasTouch: false, coarsePointer: false },
  userAgent: 'Mozilla/5.0 (Windows NT 10.0) Edg/140',
  health: { reply: { ok: true, mpv: false } },
  bridge: { connected: false, checked: true, active: false, exclusive: true, vocalsEnabled: true, features: { video: false }, pitch: 0, speakers: 'stereo', dolby: false, outputChannels: null },
  vocals: { supported: false, needsUpdate: false, enabled: false, quality: 'high', engine: null, videoId: null, song: null, songOnBrowserAudio: false },
  appReport: null,
};

beforeEach(clearBridgeHistory);

describe('redact', () => {
  it('hides the Windows user name however the path is written', () => {
    for (const path of [
      'C:\\Users\\Somchai Jaidee\\AppData\\mpv.exe',
      'C:\\\\Users\\\\somchai\\\\AppData',
      'c:/users/somchai/AppData',
      '\\\\?\\C:\\Users\\สมชาย\\AppData',
      'cannot open C:\\Users\\somchai',
    ]) expect(redact(path)).not.toMatch(/somchai|สมชาย|jaidee/i);
    expect(redact('C:\\Users\\somchai\\mpv.exe')).toBe('C:\\Users\\<user>\\mpv.exe');
  });

  it('strips addresses but keeps the words around them', () => {
    expect(redact('open https://rr1.googlevideo.com/videoplayback?ip=1.2.3.4&sig=x failed')).toBe('open <url> failed');
    expect(redact('host rr1---sn.googlevideo.com/videoplayback?ip=1.2.3.4 refused')).toBe('host <url> refused');
  });
});

describe('bridge history', () => {
  it('counts a repeating error instead of letting it push others out', () => {
    noteBridgeError('/play', 'mpv: loading failed', 1);
    for (let i = 0; i < 50; i++) noteBridgeError('/status', new Error('pipe closed'), 2 + i);
    expect(bridgeHistory().errors.map((e) => [e.path, e.count])).toEqual([['/play', 1], ['/status', 50]]);
  });

  it('keeps only the last 20 different errors', () => {
    for (let i = 0; i < 30; i++) noteBridgeError('/seek', `e${i}`, i);
    expect(bridgeHistory().errors).toHaveLength(20);
    expect(bridgeHistory().errors[0].message).toBe('e10');
  });
});

describe('buildLog', () => {
  it('holds the health reply, the errors and why the app was lost, redacted', () => {
    noteBridgeError('/play', 'cannot start C:\\Users\\somchai\\mpv.exe', 0);
    noteBridgeLost('mpv not available', 0);
    const text = buildLog(info);
    expect(text).toContain('{"ok":true,"mpv":false}');
    expect(text).toContain('/play x1: cannot start C:\\Users\\<user>\\mpv.exe');
    expect(text).toContain('declared lost: 1x, last 1970-01-01T00:00:00.000Z: mpv not available');
    expect(text).not.toContain('somchai');
  });

  it('says so for a remote, a failed /health and a new app report', () => {
    const text = buildLog({ ...info, role: 'remote', health: { error: 'forbidden origin' }, appReport: { reply: { version: '0.3.2', log: 'line at https://a.b/c' } } });
    expect(text).toContain('hidden on a remote');
    expect(text).toContain('error: forbidden origin');
    expect(text).toContain('{"version":"0.3.2"}\nvocals.log (end):\nline at <url>');
  });
});
