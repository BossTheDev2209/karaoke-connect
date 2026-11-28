export const BRIDGE_URL = 'http://127.0.0.1:8765';
export const BRIDGE_POLL_MS = 500;
export const BRIDGE_DRIFT_SEC = 0.15;
export const BRIDGE_IDLE_STALL_MS = 5000;
export const BRIDGE_LOAD_STALL_MS = 20000;

export interface BridgeStatus { videoId: string | null; timePos: number | null; duration: number | null; paused: boolean; idle: boolean; ended: boolean }

function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms);
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), ms);
  return ctrl.signal;
}

type TauriGlobal = { core: { invoke: (cmd: string, args: unknown) => Promise<unknown> } };
/** The Tauri desktop app's IPC, or undefined in a normal browser. */
export function desktopApp(): TauriGlobal | undefined {
  return typeof window === 'undefined' ? undefined : (window as { __TAURI__?: TauriGlobal }).__TAURI__;
}

/** GET when body is undefined, otherwise POST JSON. */
export async function bridgeFetch<T>(path: string, body?: unknown, timeoutMs = 1500): Promise<T> {
  const tauri = desktopApp();
  // timeoutMs does not apply here: the Rust side enforces its own 3 s timeout.
  if (tauri) return tauri.core.invoke('bridge', { path, body: body ?? null }) as Promise<T>;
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
  // longer timeout: the first play spawns mpv, which can take a few seconds
  play: (videoId: string, start = 0, paused = false, volume = 100, muted = false) =>
    bridgeFetch('/play', { videoId, start, paused, volume, muted }, 10000),
  volume: (volume: number, muted: boolean) => bridgeFetch('/volume', { volume, muted }),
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

/** False while mpv is not producing a position for the song we asked it to play. */
export function isTrackLoaded(s: BridgeStatus, expectedVideoId: string): boolean {
  return s.videoId === expectedVideoId && s.timePos != null;
}

/** True once an unloaded track has stayed so for too long; idle mpv gives up sooner than a loading one. */
export function isTrackStalled(s: BridgeStatus, expectedVideoId: string, stalledMs: number): boolean {
  return !isTrackLoaded(s, expectedVideoId) && stalledMs >= (s.idle ? BRIDGE_IDLE_STALL_MS : BRIDGE_LOAD_STALL_MS);
}

export function clampSemitones(n: number): number {
  return Math.max(-6, Math.min(6, Math.round(n)));
}

/** mpv time interpolated between polls (paused → no advance). */
export function interpolateBridgeTime(timePos: number | null, paused: boolean, polledAt: number, now: number): number | null {
  if (timePos == null) return null;
  return paused ? timePos : timePos + (now - polledAt) / 1000;
}
