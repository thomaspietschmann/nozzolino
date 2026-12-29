import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChangeTrigger } from './ChangeTrigger.js';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('syncs once shortly after the first of several changes', async () => {
  const sync = vi.fn(async () => undefined);
  const trigger = new ChangeTrigger(sync, 1000);
  trigger.schedule();
  vi.advanceTimersByTime(900);
  trigger.schedule(); // must not postpone the sync
  vi.advanceTimersByTime(100);
  expect(sync).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(5000);
  expect(sync).toHaveBeenCalledTimes(1);

  trigger.schedule();
  trigger.cancel();
  vi.advanceTimersByTime(5000);
  expect(sync).toHaveBeenCalledTimes(1);
});
