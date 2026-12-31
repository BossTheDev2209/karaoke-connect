import type { PlaybackState } from '@/types/karaoke';

export type TimingSample = {
  clockId: string;
  rttMs: number;
  songId?: string;
  /** Positive when the clock is ahead. Includes the deliberate local delay. */
  leadMs: number | null;
};

export type ProbeReply = {
  from: string;
  to: string;
  nonce: string;
  time: number;
  playing: boolean;
  songId?: string;
};

/** One outstanding round trip per follower, measured entirely on its monotonic clock. */
export function measurePlayback(
  pending: { clockId: string; nonce: string; sent: number } | null,
  reply: ProbeReply,
  now: number,
  local: PlaybackState,
): TimingSample | null {
  if (!pending || reply.from !== pending.clockId || reply.nonce !== pending.nonce) return null;
  const rttMs = now - pending.sent;
  if (!Number.isFinite(rttMs) || rttMs < 0 || rttMs > 1500 || !Number.isFinite(reply.time) || reply.time < 0) return null;
  // Only compare clocks for the same playing song. A paused pair can still measure RTT.
  const comparable = reply.playing === true && local.isPlaying && !!reply.songId && reply.songId === local.songAt?.id;
  return {
    clockId: pending.clockId,
    rttMs: Math.round(rttMs),
    songId: reply.songId,
    leadMs: comparable ? Math.round((reply.time - local.currentTime) * 1000 + rttMs / 2) : null,
  };
}

export const clampDelayMs = (ms: number) => Number.isFinite(ms) ? Math.round(Math.max(-250, Math.min(1000, ms))) : 0;

export function localPosition(roomTime: number, delayMs: number, duration = 0): number {
  const time = Math.max(0, roomTime - delayMs / 1000);
  return duration > 0 ? Math.min(time, duration) : time;
}

/** A listener's delayed output must never become a shared pause or queue undo position. */
export function transportPosition(localTime: number, roomTime: number, delayMs: number): number {
  return delayMs === 0 ? localTime : roomTime;
}

/** Small differences require two consistent probes. A stalled seek must not cause a seek loop. */
export function fineCorrection(previousMs: number | null, skewMs: number, elapsedMs: number): boolean {
  if (previousMs == null || elapsedMs < 6000 || Math.abs(skewMs) < 65 || Math.abs(previousMs) < 65) return false;
  return Math.sign(skewMs) === Math.sign(previousMs) && Math.abs(previousMs - skewMs) < 60;
}
