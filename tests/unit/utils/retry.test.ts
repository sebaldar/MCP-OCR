import { describe, expect, it, vi } from 'vitest';

import { retryWithBackoff } from '../../../src/utils/retry';

function fastSleep(): Promise<void> {
  return Promise.resolve();
}

describe('retryWithBackoff', () => {
  it('returns the result on the first successful attempt without retrying', async () => {
    const fn = vi.fn<() => Promise<string>>().mockResolvedValue('ok');

    const result = await retryWithBackoff(fn, {
      maxRetries: 3,
      isRetryable: () => true,
      sleep: fastSleep,
    });

    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries a retryable error until it succeeds, within the retry budget', async () => {
    const fn = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('transient'))
      .mockRejectedValueOnce(new Error('transient'))
      .mockResolvedValue('recovered');

    const result = await retryWithBackoff(fn, {
      maxRetries: 3,
      isRetryable: () => true,
      sleep: fastSleep,
    });

    expect(result).toBe('recovered');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('throws immediately without retrying when the error is not retryable', async () => {
    const nonTransient = new Error('validation failed');
    const fn = vi.fn<() => Promise<string>>().mockRejectedValue(nonTransient);
    const isRetryable = vi.fn().mockReturnValue(false);

    await expect(
      retryWithBackoff(fn, { maxRetries: 3, isRetryable, sleep: fastSleep }),
    ).rejects.toBe(nonTransient);

    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('gives up and rethrows once the retry budget is exhausted', async () => {
    const persistent = new Error('still failing');
    const fn = vi.fn<() => Promise<string>>().mockRejectedValue(persistent);

    await expect(
      retryWithBackoff(fn, { maxRetries: 2, isRetryable: () => true, sleep: fastSleep }),
    ).rejects.toBe(persistent);

    // 1 initial attempt + 2 retries = 3 calls total
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('invokes onRetry with the 1-based attempt number for every retry', async () => {
    const fn = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('e1'))
      .mockRejectedValueOnce(new Error('e2'))
      .mockResolvedValue('ok');
    const onRetry = vi.fn();

    await retryWithBackoff(fn, {
      maxRetries: 3,
      isRetryable: () => true,
      onRetry,
      sleep: fastSleep,
    });

    expect(onRetry).toHaveBeenNthCalledWith(1, 1, expect.any(Error));
    expect(onRetry).toHaveBeenNthCalledWith(2, 2, expect.any(Error));
  });

  it('sleeps with an exponentially growing base delay plus jitter bounded by one base delay', async () => {
    const fn = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('e1'))
      .mockRejectedValueOnce(new Error('e2'))
      .mockResolvedValue('ok');
    const sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue(undefined);

    await retryWithBackoff(fn, {
      maxRetries: 3,
      baseDelayMs: 100,
      isRetryable: () => true,
      sleep,
    });

    expect(sleep).toHaveBeenCalledTimes(2);
    const [firstDelay] = sleep.mock.calls[0]!;
    const [secondDelay] = sleep.mock.calls[1]!;
    // attempt 1: base * 2^0 = 100, plus jitter in [0, 100)
    expect(firstDelay).toBeGreaterThanOrEqual(100);
    expect(firstDelay).toBeLessThan(200);
    // attempt 2: base * 2^1 = 200, plus jitter in [0, 100)
    expect(secondDelay).toBeGreaterThanOrEqual(200);
    expect(secondDelay).toBeLessThan(300);
  });

  it('does not retry at all when maxRetries is 0', async () => {
    const error = new Error('nope');
    const fn = vi.fn<() => Promise<string>>().mockRejectedValue(error);

    await expect(
      retryWithBackoff(fn, { maxRetries: 0, isRetryable: () => true, sleep: fastSleep }),
    ).rejects.toBe(error);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
