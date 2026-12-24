import type { VocalQuality, VocalsReply } from '@/lib/vocals';
import type { YouTubeAction } from '@/lib/youtubeAccount';
import { noteBridgeError } from '@/lib/debugLog';

export const BRIDGE_POLL_MS = 500;
export const BRIDGE_DRIFT_SEC = 0.15;
export const BRIDGE_IDLE_STALL_MS = 5000;
export const BRIDGE_LOAD_STALL_MS = 20000;

export const SPEAKER_MODES = ['stereo', 'fill', 'surround'] as const;
export type SpeakerMode = typeof SPEAKER_MODES[number];
/** The speaker a test is playing now. */
export interface SpeakerTest { speaker: 'FL' | 'FR' | 'FC' | 'LFE' | 'SL' | 'SR' | 'BL' | 'BR'; index: number; total: number }
/** `outputChannels` (what the device really got) and `speakerTest` are missing on an older app. */
export interface BridgeStatus { videoId: string | null; timePos: number | null; duration: number | null; paused: boolean; idle: boolean; ended: boolean; outputChannels?: number | null; speakerTest?: SpeakerTest | null }
/** Reply of `/health`. Every field after `ok` is missing on an older app. */
export interface BridgeHealth { ok: boolean; vocals?: boolean; exclusiveToggle?: true; video?: true; vocalsMax?: number; vocalQualities?: VocalQuality[]; youtubeSignIn?: boolean; log?: boolean; speakers?: SpeakerMode[]; dolby?: true; speakerTest?: true; discord?: boolean }
/** Reply of `/update`. `off`: a build without updates. `next` is the version found, `progress` its download from 0 to 1. */
export interface AppUpdate { version: string; state: 'off' | 'idle' | 'checking' | 'downloading' | 'ready' | 'current' | 'failed'; next: string | null; progress: number }
/** Direct stream address for the stage's `<video>`; yt-dlp resolved it. */
export interface ClipAddress { url: string; width: number; height: number }

type TauriGlobal = { core: { invoke: (cmd: string, args: unknown) => Promise<unknown> } };
/** The Tauri desktop app's IPC, or undefined in a normal browser. */
export function desktopApp(): TauriGlobal | undefined {
  return typeof window === 'undefined' ? undefined : (window as { __TAURI__?: TauriGlobal }).__TAURI__;
}

/** GET when body is undefined, otherwise POST JSON. The Rust side enforces its own timeout. */
export async function bridgeFetch<T>(path: string, body?: unknown): Promise<T> {
  const tauri = desktopApp();
  if (!tauri) throw new Error('audio bridge needs the desktop app');
  try {
    return await (tauri.core.invoke('bridge', { path, body: body ?? null }) as Promise<T>);
  } catch (e) {
    noteBridgeError(path, e); // for "Copy log"
    throw e;
  }
}

/**
 * The reason a `/play` was refused, when the app wrote it for people: a sentence such as "Could not reach YouTube.".
 * Older apps reject with mpv's own words ("mpv: ...", lower case, no full stop), which are not shown.
 */
export function appReason(error: unknown): string | undefined {
  return typeof error === 'string' && /^\p{Lu}.*\.$/su.test(error) ? error : undefined;
}

/** Drops undefined fields so an older app sees exactly the body it always got. */
function definedOnly<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** What this device saved; anything unknown is stereo. */
export const parseSpeakerMode = (v: unknown): SpeakerMode => SPEAKER_MODES.find((m) => m === v) ?? 'stereo';

/** The speaker fields of `/play`. Empty for an app that does not offer them; `retry` (normal sound) leaves Dolby out. */
export function soundArgs(f: { speakers: SpeakerMode[]; dolby: boolean }, mode: SpeakerMode, dolby: boolean, retry = false): { speakers?: SpeakerMode; dolby?: true } {
  if (!f.speakers.length) return {};
  const speakers = f.speakers.includes(mode) ? mode : 'stereo';
  return f.dolby && dolby && speakers !== 'stereo' && !retry ? { speakers, dolby: true } : { speakers };
}

export const bridge = {
  health: () => bridgeFetch<BridgeHealth>('/health'),
  /** Versions and the end of vocals.log; only for apps whose `/health` offers it. */
  log: () => bridgeFetch<unknown>('/log'),
  /** `exclusive` = bit-perfect (WASAPI exclusive); omitted means true, as before. */
  play: (videoId: string, start = 0, paused = false, volume = 100, muted = false, instrumental = false, exclusive?: boolean, sound?: ReturnType<typeof soundArgs>) =>
    bridgeFetch('/play', { videoId, start, paused, volume, muted, instrumental, ...definedOnly({ exclusive }), ...sound }),
  /** Plays each speaker in turn; `/status` names it. Only for apps whose `/health` offers it. */
  speakerTest: (speakers: SpeakerMode, dolby: boolean, exclusive: boolean) => bridgeFetch('/speakertest', { speakers, dolby, exclusive }),
  /** Songs wanted without vocals, most urgent first (`at` = playhead of the first); also returns their progress. `enabled` persists the switch. */
  vocals: (videoIds: string[], at = 0, opts?: { enabled?: boolean; quality?: VocalQuality }) => bridgeFetch<VocalsReply>('/vocals', {
    videoIds, at: Number.isFinite(at) ? Math.max(0, at) : 0, ...definedOnly(opts ?? {}),
  }),
  video: (videoId: string, maxHeight?: number, fresh?: boolean) => bridgeFetch<ClipAddress>('/video', { videoId, ...definedOnly({ maxHeight, fresh }) }),
  /** The app's optional YouTube sign-in; only for apps whose `/health` offers it. The reply is checked by `parseYouTube`. */
  youtube: (action: YouTubeAction) => bridgeFetch<unknown>('/youtube', { action }),
  /** The song on this PC's Discord profile, null for none; only for apps whose `/health` offers it. No times: paused. */
  discord: (song: { videoId: string; title: string; artist: string; start?: number; end?: number } | null) => bridgeFetch('/discord', { song }),
  /** The app's version and update. `install` closes the app, installs and opens it again. Apps up to 0.6.0 reject it. */
  update: (action: 'status' | 'check' | 'install') => bridgeFetch<AppUpdate>('/update', { action }),
  volume: (volume: number, muted: boolean) => bridgeFetch('/volume', { volume, muted }),
  pause: (paused: boolean) => bridgeFetch('/pause', { paused }),
  seek: (time: number) => bridgeFetch('/seek', { time }),
  pitch: (semitones: number) => bridgeFetch('/pitch', { semitones: clampSemitones(semitones) }),
  stop: () => bridgeFetch('/stop', {}),
  status: () => bridgeFetch<BridgeStatus>('/status'),
};

/** Whether mpv plays the sound now. An app that predates the switches plays only bit-perfect; the others also for vocals or the clip. */
export function bridgeActive(connected: boolean, exclusive: boolean, vocalsEnabled: boolean, f: { exclusiveToggle?: boolean; vocals?: boolean; video?: boolean }): boolean {
  if (!connected) return false;
  if (!f.exclusiveToggle) return exclusive;
  return exclusive || (vocalsEnabled && !!f.vocals) || !!f.video;
}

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
