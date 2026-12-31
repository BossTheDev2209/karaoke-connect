import { validQuality } from "./clockQuality";
import type { PlaybackState, User } from "@/types/karaoke";

/** Seek correction fires once a follower drifts more than this many seconds. */
export const DRIFT_THRESHOLD_SEC = 0.35;

/** Live positions use the receiver's clock because device wall clocks can differ.
 * Saved snapshots retain their original timestamp so their age is preserved. */
export function receiveLivePlayback(state: PlaybackState, receivedAt: number, transitMs = 0): PlaybackState {
  // Backdate a live anchor by the measured one-way estimate. Never compare remote wall clocks.
  return { ...state, lastUpdate: receivedAt - (state.isPlaying ? transitMs : 0) };
}

/** Where playback *should* be right now, projecting from the last authoritative anchor. */
export function expectedPosition(state: PlaybackState, now: number): number {
  if (!state.isPlaying) return state.currentTime;
  const elapsedSec = Math.max(0, (now - state.lastUpdate) / 1000);
  return state.currentTime + elapsedSec;
}

export function shouldCorrect(
  localTime: number,
  expected: number,
  threshold: number = DRIFT_THRESHOLD_SEC
): boolean {
  return Math.abs(localTime - expected) > threshold;
}

export function canBroadcastClockState({
  isClock,
  hasAuthoritativeState,
}: {
  isClock: boolean;
  hasAuthoritativeState: boolean;
}): boolean {
  return isClock && hasAuthoritativeState;
}

// Ownership remains stable when the best network path changes.
export function roomReference(users: User[], previousClockId?: string | null): string | null {
  const players = users.filter((u) => (u.role ?? "player") === "player");
  if (players.length === 0) return null;
  const established = players.filter((u) => u.hasAuthoritativeState !== false);
  const ready = established.length > 0 ? established : players;
  // Presence and the initial snapshot can arrive in either order. Once the
  // creator is ready, all clients must agree even if they initially chose self.
  const creators = ready.filter(u => u.roomCreator);
  const candidates = creators.length ? creators : ready;
  if (previousClockId && candidates.some((u) => u.id === previousClockId)) {
    return previousClockId;
  }
  return candidates.reduce((clock, user) => user.id < clock.id ? user : clock).id;
}

export function electClock(users: User[], previousClockId?: string | null): string | null {
  const fallback = roomReference(users, previousClockId);
  const measured = users.filter(u => u.role !== 'remote' && u.hasAuthoritativeState === true && validQuality(u.clockQuality));
  if (!measured.length) return fallback;
  // Keep a new room on the creator during the initial measurement window.
  const creator = users.find(u => u.id === fallback && u.roomCreator);
  if (creator && !validQuality(creator.clockQuality)) return fallback;
  const best = Math.min(...measured.map(u => u.clockQuality!.cost));
  // Equivalent connections prefer the creator, then the longest measured
  // participant. Never compare PCs' wall clocks or use a local tie-break.
  const close = measured.filter(u => u.clockQuality!.cost < best + 50);
  close.sort((a, b) => Number(!!b.roomCreator) - Number(!!a.roomCreator)
    || a.clockQuality!.order - b.clockQuality!.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return close[0].id;
}

/** A promoted guest must never export their private Discord lead to the room. */
export function roomAnchor(live: PlaybackState, delayMs: number): PlaybackState {
  return delayMs === 0 ? live : { ...live, currentTime: Math.max(0, live.currentTime + delayMs / 1000) };
}
