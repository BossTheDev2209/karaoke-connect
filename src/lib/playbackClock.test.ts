import { describe, it, expect } from "vitest";
import { canBroadcastClockState, expectedPosition, receiveLivePlayback, shouldCorrect, electClock } from "./playbackClock";
import type { PlaybackState, User } from "@/types/karaoke";

describe("receiveLivePlayback", () => {
  it.each([-8000, 8000])("avoids repeated seeks with %i ms guest clock skew", (skew) => {
    for (const elapsed of [0, 5, 10, 15]) {
      const live = {
        ...baseState,
        currentTime: baseState.currentTime + elapsed,
        lastUpdate: baseState.lastUpdate + elapsed * 1000,
      };
      const receivedAt = live.lastUpdate + skew;
      const local = receiveLivePlayback(live, receivedAt);
      expect(local).toEqual({ ...live, lastUpdate: receivedAt });
      for (let tick = 1; tick <= 5; tick++) {
        const expected = expectedPosition(local, receivedAt + tick * 1000);
        expect(shouldCorrect(live.currentTime + tick, expected)).toBe(false);
      }
    }
  });

  it("keeps paused playback frozen after receipt", () => {
    const paused = receiveLivePlayback({ ...baseState, isPlaying: false }, 992_000);
    expect(expectedPosition(paused, 995_000)).toBe(30);
  });

  it("still corrects real playback drift", () => {
    const local = receiveLivePlayback(baseState, 992_000);
    expect(shouldCorrect(30, expectedPosition(local, 993_000))).toBe(true);
  });
});

const baseState: PlaybackState = {
  isPlaying: true,
  currentTime: 30,
  currentSongIndex: 0,
  lastUpdate: 1_000_000,
};

const user = (id: string, role: User["role"] = "player", joinedAt?: number): User => ({
  id,
  nickname: id,
  avatarId: "",
  isSpeaking: false,
  role,
  joinedAt,
});

describe("expectedPosition", () => {
  it("advances by wall-clock elapsed time while playing", () => {
    // 2s after lastUpdate => 30 + 2 = 32
    expect(expectedPosition(baseState, 1_002_000)).toBeCloseTo(32, 5);
  });

  it("returns the frozen time when paused", () => {
    const paused = { ...baseState, isPlaying: false };
    expect(expectedPosition(paused, 1_002_000)).toBe(30);
  });

  it("never goes backwards if now precedes lastUpdate", () => {
    expect(expectedPosition(baseState, 999_000)).toBe(30);
  });
});

describe("shouldCorrect", () => {
  it("is false for small drift", () => {
    expect(shouldCorrect(30.0, 30.2)).toBe(false);
  });
  it("is true once drift exceeds the threshold", () => {
    expect(shouldCorrect(30.0, 31.0)).toBe(true);
  });
});

describe("electClock", () => {
  it("returns null when there are no players", () => {
    expect(electClock([user("a", "remote"), user("b", "remote")])).toBeNull();
  });

  it("uses id as a deterministic fallback for legacy presences", () => {
    const users = [user("zeta"), user("alpha"), user("mid")];
    expect(electClock(users)).toBe("alpha");
  });

  it("ignores cross-device joinedAt clock skew", () => {
    const users = [user("aaaa", "player", 500_000), user("zzzz", "player", -500_000)];
    expect(electClock(users)).toBe("aaaa");
  });

  it("keeps an established clock when a fresh lower-id player joins", () => {
    const established = { ...user("zzzz"), hasAuthoritativeState: true };
    const fresh = { ...user("aaaa"), hasAuthoritativeState: false };
    expect(electClock([established, fresh])).toBe("zzzz");
  });

  it("re-elects the remaining player when the established clock leaves", () => {
    const remaining = { ...user("aaaa"), hasAuthoritativeState: false };
    const established = { ...user("zzzz"), hasAuthoritativeState: true };

    expect(electClock([remaining, established])).toBe("zzzz");
    expect(electClock([remaining])).toBe("aaaa");
  });

  it("does NOT let a lower-id player steal the clock once it becomes authoritative (sticky)", () => {
    // host 'zzzz' is the standing clock; a lower-id player joins and (after one
    // broadcast) also reports authoritative state. It must not take over.
    const host = { ...user("zzzz"), hasAuthoritativeState: true };
    const joiner = { ...user("aaaa"), hasAuthoritativeState: true };
    expect(electClock([host, joiner], "zzzz")).toBe("zzzz");
  });

  it("converges on a ready creator even if a guest elected itself first", () => {
    const host = { ...user("zzzz"), roomCreator: true, hasAuthoritativeState: true };
    const guest = { ...user("aaaa"), hasAuthoritativeState: true };
    expect(electClock([guest, host], guest.id)).toBe(host.id);
    expect(electClock([host, guest], host.id)).toBe(host.id);
    expect(electClock([guest, { ...host, hasAuthoritativeState: false }], guest.id)).toBe(guest.id);
    expect(electClock([guest, { ...host, role: "remote" }], host.id)).toBe(guest.id);
    expect(electClock([guest], host.id)).toBe(guest.id);
  });

  it("re-elects the lowest id only when the sticky clock has left", () => {
    const joiner = { ...user("aaaa"), hasAuthoritativeState: true };
    const other = { ...user("mmmm"), hasAuthoritativeState: true };
    // previous clock 'zzzz' is gone => fall back to lowest id among players
    expect(electClock([joiner, other], "zzzz")).toBe("aaaa");
  });

  it("falls back to lowest id for the initial election (no previous clock)", () => {
    const a = { ...user("aaaa"), hasAuthoritativeState: true };
    const b = { ...user("zzzz"), hasAuthoritativeState: true };
    expect(electClock([a, b])).toBe("aaaa");
  });

  it("ignores remotes when electing", () => {
    const users = [user("aaa", "remote"), user("bbb", "player")];
    expect(electClock(users)).toBe("bbb");
  });

  it("treats missing role as player (backwards compatible)", () => {
    const legacy: User = { id: "x", nickname: "x", avatarId: "", isSpeaking: false };
    expect(electClock([legacy])).toBe("x");
  });
});

describe("canBroadcastClockState", () => {
  it("blocks a fresh elected clock from broadcasting default state", () => {
    expect(canBroadcastClockState({ isClock: true, hasAuthoritativeState: false })).toBe(false);
  });

  it("allows only an authoritative elected clock", () => {
    expect(canBroadcastClockState({ isClock: true, hasAuthoritativeState: true })).toBe(true);
    expect(canBroadcastClockState({ isClock: false, hasAuthoritativeState: true })).toBe(false);
  });
});
