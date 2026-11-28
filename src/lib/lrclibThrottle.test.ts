import { describe, it, expect, vi } from 'vitest';
import { fetchRetrying429, runInBatches } from '../../supabase/functions/fetch-lyrics/providers';

describe('runInBatches', () => {
  it('runs a few at a time and stops once the result is good enough', async () => {
    let running = 0;
    let peak = 0;
    const started: number[] = [];
    const tasks = Array.from({ length: 10 }, (_, i) => async () => {
      started.push(i);
      peak = Math.max(peak, ++running);
      await Promise.resolve();
      running--;
      return i;
    });
    const settled = await runInBatches(tasks, 3, (s) => s.length >= 6);
    expect(peak).toBe(3);
    expect(started).toEqual([0, 1, 2, 3, 4, 5]);
    expect(settled.map((s) => s.status === 'fulfilled' && s.value)).toEqual([0, 1, 2, 3, 4, 5]);
  });
  it('keeps going past failures', async () => {
    const settled = await runInBatches([() => Promise.reject(new Error('x')), async () => 1], 1, () => false);
    expect(settled.map((s) => s.status)).toEqual(['rejected', 'fulfilled']);
  });
});

describe('fetchRetrying429', () => {
  const reply = (status: number) => new Response('{}', { status, headers: { 'retry-after': '0' } });

  it('retries a throttled request', async () => {
    const f = vi.fn().mockResolvedValueOnce(reply(429)).mockResolvedValueOnce(reply(200));
    expect((await fetchRetrying429('u', {}, f)).status).toBe(200);
    expect(f).toHaveBeenCalledTimes(2);
  });
  it('gives up after two retries', async () => {
    const f = vi.fn(async () => reply(429));
    expect((await fetchRetrying429('u', {}, f)).status).toBe(429);
    expect(f).toHaveBeenCalledTimes(3);
  });
  it('stops waiting when aborted', async () => {
    const controller = new AbortController();
    const f = vi.fn(async () => new Response('{}', { status: 429, headers: { 'retry-after': '3' } }));
    const pending = fetchRetrying429('u', { signal: controller.signal }, f);
    setTimeout(() => controller.abort(), 5);
    await expect(pending).rejects.toThrow('aborted');
  });
});
