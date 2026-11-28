export const BRIDGE_URL = 'http://127.0.0.1:8765';
export const BRIDGE_POLL_MS = 500;
export const BRIDGE_DRIFT_SEC = 0.15;

export interface BridgeStatus { videoId: string | null; timePos: number | null; duration: number | null; paused: boolean; idle: boolean; ended: boolean }

function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms);
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), ms);
  return ctrl.signal;
}

/** GET when body is undefined, otherwise POST JSON. */
export async function bridgeFetch<T>(path: string, body?: unknown, timeoutMs = 1500): Promise<T> {
  const init: RequestInit = { signal: timeoutSignal(timeoutMs) };
  if (body !== undefined) {
    init.method = 'POST';
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`${BRIDGE_URL}${path}`, init);
  if (!res.ok) throw new Error(`bridge ${path}: HTTP ${res.status}`);
  return res.json() as Promise<T>;
}

export const bridge = {
  health: () => bridgeFetch<{ ok: boolean }>('/health', undefined, 800),
  play: (videoId: string, start = 0, paused = false) => bridgeFetch('/play', { videoId, start, paused }),
  pause: (paused: boolean) => bridgeFetch('/pause', { paused }),
  seek: (time: number) => bridgeFetch('/seek', { time }),
  pitch: (semitones: number) => bridgeFetch('/pitch', { semitones: clampSemitones(semitones) }),
  stop: () => bridgeFetch('/stop', {}),
  status: () => bridgeFetch<BridgeStatus>('/status'),
};

/** Seek the video when it drifts from mpv by more than the threshold. */
export function videoNeedsCorrection(videoTime: number, mpvTime: number | null): boolean {
  return mpvTime != null && Math.abs(videoTime - mpvTime) > BRIDGE_DRIFT_SEC;
}

/** True exactly when mpv reports the end of the song we asked it to play. */
export function isTrackFinished(s: BridgeStatus, expectedVideoId: string | null): boolean {
  return !!expectedVideoId && s.ended && s.videoId === expectedVideoId;
}

export function clampSemitones(n: number): number {
  return Math.max(-6, Math.min(6, Math.round(n)));
}

/** mpv time interpolated between polls (paused → no advance). */
export function interpolateBridgeTime(timePos: number | null, paused: boolean, polledAt: number, now: number): number | null {
  if (timePos == null) return null;
  return paused ? timePos : timePos + (now - polledAt) / 1000;
}
