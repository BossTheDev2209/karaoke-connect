import { describe, expect, it } from 'vitest';
import { connectionCost, monitorConnection } from './clockQuality';
import { electClock, roomAnchor, roomReference } from './playbackClock';
import type { User } from '@/types/karaoke';

const player = (id: string, cost: number, order: number): User => ({
  id, nickname: id, avatarId: '', isSpeaking: false, role: 'player',
  hasAuthoritativeState: true, clockQuality: { cost, order, rttMs: cost },
});

describe('relay measurements', () => {
  it('penalizes sustained jitter and missed deadlines but ignores a single spike', () => {
    expect(connectionCost([40, 40, 40, 40, 1300])).toBe(40);
    expect(connectionCost([40, 40, 40, 40, null])).toBe(40);
    expect(connectionCost([20, 60, 20, 60, 60])).toBeGreaterThan(40);
    expect(connectionCost([40, null, 40, null, 40])).toBeGreaterThan(150);
  });

  it('waits for baseline, sustained change and cooldown despite transient outages', () => {
    const sample = monitorConnection();
    const feed = (start: number, values: (number | null)[]) =>
      values.map((v, i) => sample(v, (start + i) * 3000)).filter(Boolean);
    expect(feed(0, [30, 30, 30, 30])).toEqual([]);
    expect(feed(4, [30])).toEqual([{ cost: 30, rttMs: 30 }]);
    expect(feed(5, [null, 30, 30, 30, 30, 30, 30, 30, 30, 30])).toEqual([]);
    expect(feed(15, [300, 300, 300])).toEqual([]);
    expect(feed(18, [300, 300, 300, 300])).toHaveLength(1);
    expect(feed(22, [20, 20, 20, 20, 20, 20])).toEqual([]);
    expect(feed(28, [20, 20, 20])).toHaveLength(1);
  });
});

describe('four player clock handoff', () => {
  const host = { ...player('host', 460, 1), roomCreator: true };
  const a = player('a', 40, 2);
  const b = player('b', 160, 3);
  const c = player('c', 250, 4);
  it('converges regardless of presence order or previous leader and keeps ownership separate', () => {
    for (const client of [host, a, b, c]) {
      for (const room of [[host, a, b, c], [b, c, a, host]]) {
        expect(electClock(room, client.id)).toBe('a');
        expect(roomReference(room, client.id)).toBe('host');
        expect(electClock([host, player('a', 350, 2), c, b], client.id)).toBe('b');
      }
    }
  });

  it('retains equivalent established players, ignores remotes and fails over on departure', () => {
    const late = player('0', 20, 5);
    expect(electClock([host, a, b, late])).toBe('a');
    expect(electClock([host, a, { ...late, hasAuthoritativeState: false }])).toBe('a');
    expect(electClock([host, b, c, { ...a, role: 'remote' }], 'a')).toBe('b');
    expect(electClock([host, b, c], 'a')).toBe('b');
    expect(electClock([host, { ...a, clockQuality: { cost: -1, order: 1, rttMs: 0 } }])).toBe('host');
  });

  it('never broadcasts a promoted guest’s private timing adjustment', () => {
    const live = { currentTime: 30.25, currentSongIndex: 0, lastUpdate: 100, isPlaying: true };
    expect(roomAnchor(live, -250).currentTime).toBe(30);
    expect(roomAnchor(live, 0).currentTime).toBe(30.25);
    expect(roomAnchor({ ...live, currentTime: 0 }, -250).currentTime).toBe(0);
  });
});
