import { describe, expect, it } from 'vitest';
import { isSearchLimit, searchLimitEnds } from './searchLimit';

const failed = (body: string) => ({ context: new Response(body, { status: 500 }) });

describe('isSearchLimit', () => {
  it('knows the quota message from other failures', async () => {
    expect(await isSearchLimit(failed(JSON.stringify({ error: 'The request cannot be completed because you have exceeded your <a href="/x">quota</a>.' })))).toBe(true);
    expect(await isSearchLimit(failed(JSON.stringify({ error: 'YouTube API not configured' })))).toBe(false);
    expect(await isSearchLimit(failed('<html>'))).toBe(false);
    expect(await isSearchLimit(new TypeError('Failed to fetch'))).toBe(false);
    expect(await isSearchLimit(null)).toBe(false);
  });
});

describe('searchLimitEnds', () => {
  it.each([
    ['2026-12-24T03:20:00Z', '2026-12-24T08:00:00.000Z'], // winter, UTC-8
    ['2026-12-24T08:00:00Z', '2026-12-25T08:00:00.000Z'],
    ['2026-07-01T09:00:00Z', '2026-07-02T07:00:00.000Z'], // summer, UTC-7
  ])('%s ends at %s', (now, end) => expect(searchLimitEnds(Date.parse(now)).toISOString()).toBe(end));
});
