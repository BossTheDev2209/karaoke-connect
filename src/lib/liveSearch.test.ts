import { afterEach, expect, it, vi } from 'vitest';
import { createLiveSearch } from './liveSearch';

afterEach(() => { vi.useRealTimers(); });

it('searches only the final edit after typing stops', () => {
  vi.useFakeTimers();
  const live = createLiveSearch();
  const search = vi.fn();
  live.schedule(() => search('Ex'));
  vi.advanceTimersByTime(500);
  live.schedule(() => search('Ex nihilo'));
  vi.advanceTimersByTime(599);
  expect(search).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(search.mock.calls).toEqual([['Ex nihilo']]);
});

it('submits immediately without a duplicate and ignores superseded responses', () => {
  vi.useFakeTimers();
  const live = createLiveSearch();
  const search = vi.fn();
  live.schedule(search);
  const first = live.start();
  vi.runAllTimers();
  expect(search).not.toHaveBeenCalled();
  live.schedule(search);
  expect(first.aborted).toBe(true);
  live.cancel();
  vi.runAllTimers();
  expect(search).not.toHaveBeenCalled();
  const next = live.start();
  expect(next.aborted).toBe(false);
  live.cancel();
  expect(next.aborted).toBe(true);
});
