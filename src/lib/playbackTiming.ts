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

// This RTT goes via the room relay, not Discord. Use it only as a network
// proxy. The 80 ms processing allowance is adjustable by ear on each guest.
export function estimateLead(samples: number[], previous?: number): number {
  const sorted = samples.filter(ms => Number.isFinite(ms) && ms > 0 && ms <= 1000).slice(-7).sort((a,b) => a-b);
  if (sorted.length < 3) return previous ?? 150;
  const median = sorted[Math.floor(sorted.length / 2)];
  return leadFromRoundTrip(median, previous);
}

export function leadFromRoundTrip(median: number, previous?: number) {
  const estimate = Math.min(350, 80 + Math.round(median / 20) * 10);
  return previous != null && Math.abs(estimate - previous) < 30 ? previous : estimate;
}

export function guestLeadMs(estimate: number, calibration: string | null) {
  if (calibration === 'off') return 0;
  const trim = Number(calibration);
  return Math.min(500, Math.max(10, estimate + (Number.isFinite(trim) ? Math.round(trim) : 0)));
}

// Extra visual preparation time, independent of the audio/network estimate.
// Line transitions already start 350 ms early. This also advances the word sweep.
export function preparationMs(value: string | null) {
  const ms = Number(value);
  return value?.trim() && Number.isFinite(ms) ? Math.round(Math.max(0, Math.min(400, ms))) : 150;
}

export function cueTime(seconds: number, personalDelay: number, preparation: number) {
  return personalDelay < 0 ? seconds + preparation / 1000 : seconds;
}

export function localPosition(roomTime: number, delayMs: number, duration = 0): number {
  const time = Math.max(0, roomTime - delayMs / 1000);
  return duration > 0 ? Math.min(time, duration) : time;
}

/** A guest's early output must never become a shared pause or queue undo position. */
export function transportPosition(localTime: number, roomTime: number, delayMs: number): number {
  return delayMs === 0 ? localTime : roomTime;
}

/** Small differences require two consistent probes. A stalled seek must not cause a seek loop. */
export function fineCorrection(previousMs: number | null, skewMs: number, elapsedMs: number): boolean {
  if (previousMs == null || elapsedMs < 6000 || Math.abs(skewMs) < 65 || Math.abs(previousMs) < 65) return false;
  return Math.sign(skewMs) === Math.sign(previousMs) && Math.abs(previousMs - skewMs) < 60;
}
