// WebSocket acknowledgements measure the actual room relay path. A timeout
// means a missed deadline, not a count of individual lost TCP packets.
export const PROBE_INTERVAL = 3000;
export const PROBE_DEADLINE = 1800;

export type ClockQuality = { cost: number; order: number; rttMs: number };

export function connectionCost(samples: (number | null)[]) {
  // Drop the single worst sample so one scheduling hiccup cannot force a handoff.
  const window = [...samples].sort((a, b) => (a ?? Infinity) - (b ?? Infinity));
  if (window.length >= 5) window.pop();
  const received = window.filter((ms): ms is number => ms !== null);
  if (!received.length) return PROBE_DEADLINE;
  const mean = received.reduce((a, b) => a + b, 0) / received.length;
  const jitter = received.reduce((sum, ms) => sum + Math.abs(ms - mean), 0) / received.length;
  const misses = window.length - received.length;
  return Math.round(mean + jitter + 600 * misses / window.length);
}

// Advertise a stable score through presence. Local timers never directly
// elect a leader, so late joiners see the same decision as existing players.
export function monitorConnection() {
  const samples: (number | null)[] = [];
  let published: number | undefined;
  let direction = 0;
  let streak = 0;
  let lastChange = -Infinity;
  return (result: number | null, now: number) => {
    samples.push(result);
    if (samples.length > 7) samples.shift();
    if (samples.length < 5) return;
    const cost = connectionCost(samples);
    const delta = published === undefined ? 0 : cost - published;
    const trend = Math.abs(delta) >= 60 ? Math.sign(delta) : 0;
    streak = trend && direction === trend ? streak + 1 : 1;
    direction = trend;
    if (published !== undefined && (!trend || streak < 3 || now - lastChange < 30_000)) return;
    lastChange = now;
    published = cost;
    streak = 0;
    const times = samples.filter((ms): ms is number => ms !== null).sort((a, b) => a - b);
    return { cost, rttMs: Math.round(times[Math.floor(times.length / 2)] ?? PROBE_DEADLINE) };
  };
}

export function validQuality(q?: ClockQuality): q is ClockQuality {
  return !!q && Number.isInteger(q.cost) && q.cost >= 0 && q.cost <= 5000 &&
    Number.isInteger(q.rttMs) && q.rttMs >= 0 && q.rttMs <= PROBE_DEADLINE &&
    Number.isSafeInteger(q.order) && q.order >= 0;
}
