/** True when song search failed because YouTube's daily allowance for this site is used up. */
export async function isSearchLimit(error: unknown): Promise<boolean> {
  const reply = (error as { context?: unknown } | null)?.context;
  if (!(reply instanceof Response)) return false;
  try { return /quota/i.test(String((await reply.clone().json())?.error)); } catch { return false; }
}

const HOUR = 3_600_000;

/** When the allowance is back: the next midnight in California, as Google counts it. */
export function searchLimitEnds(now: number): Date {
  const hourThere = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', hourCycle: 'h23' });
  // On the hour everywhere: Pacific time is a whole number of hours from UTC. A day has up to 25 of them.
  let at = Math.floor(now / HOUR) * HOUR + HOUR;
  for (let i = 0; i < 25 && Number(hourThere.format(at)) !== 0; i++) at += HOUR;
  return new Date(at);
}
