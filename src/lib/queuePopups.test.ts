import { describe, expect, it } from 'vitest';
import { queuePopupsOn, setQueuePopups } from './queuePopups';

describe('queue messages', () => {
  it('are on until turned off, even when storage is missing', () => {
    expect(queuePopupsOn()).toBe(true);
    setQueuePopups(false);
    expect(queuePopupsOn()).toBe(false);
    setQueuePopups(true);
    expect(queuePopupsOn()).toBe(true);
  });
});
