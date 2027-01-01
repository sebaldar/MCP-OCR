import { describe, expect, it, vi } from 'vitest';

import { MAX_RETRY_AFTER_TOTAL_MS, parseRetryAfter, retryWithBackoff } from '../../../src/utils/retry';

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

describe('retryWithBackoff with a requested wait', () => {
  function run(
    waits: readonly number[],
  ): { result: Promise<string>; fn: ReturnType<typeof vi.fn>; sleep: ReturnType<typeof vi.fn> } {
    const fn = vi.fn<() => Promise<string>>();
    for (const wait of waits) {
      fn.mockRejectedValueOnce(wait);
    }
    fn.mockResolvedValue('ok');
    const sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue(undefined);
    const result = retryWithBackoff(fn, {
      maxRetries: 3,
      baseDelayMs: 100,
      isRetryable: () => true,
      retryAfterMs: (error) => error as number,
      sleep,
    });
    return { result, fn, sleep };
  }

  it('waits as long as requested when that exceeds the backoff', async () => {
    const { result, sleep } = run([5000]);
    await expect(result).resolves.toBe('ok');
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep.mock.calls[0]![0]).toBe(5000);
  });

  it('never waits less than the backoff', async () => {
    const { result, sleep } = run([1]);
    await result;
    expect(sleep.mock.calls[0]![0]).toBeGreaterThanOrEqual(100);
  });

  it('accepts exactly the maximum wait and gives up at once beyond it', async () => {
    await expect(run([MAX_RETRY_AFTER_TOTAL_MS]).result).resolves.toBe('ok');

    const { result, fn, sleep } = run([MAX_RETRY_AFTER_TOTAL_MS + 1]);
    await expect(result).rejects.toBe(MAX_RETRY_AFTER_TOTAL_MS + 1);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('applies the maximum to the sum of the waits, not to each one', async () => {
    const { result, fn } = run([12_000, 12_000]);
    await expect(result).rejects.toBe(12_000);
    expect(fn).toHaveBeenCalledTimes(2);
  });
});

describe('parseRetryAfter', () => {
  it.each([
    ['3', 3000],
    ['0', 0],
    ['0.5', 500],
    [' 2 ', 2000],
    ['', undefined],
    ['soon', undefined],
    ['-5', undefined],
    [null, undefined],
    [undefined, undefined],
  ])('parses %j as %s ms', (value, expected) => {
    expect(parseRetryAfter(value)).toBe(expected);
  });

  it('parses an HTTP date, treating one in the past as no wait', () => {
    const inTenSeconds = parseRetryAfter(new Date(Date.now() + 10_000).toUTCString());
    expect(inTenSeconds).toBeGreaterThan(8000);
    expect(inTenSeconds).toBeLessThanOrEqual(10_000);
    expect(parseRetryAfter('Wed, 21 Oct 2015 07:28:00 GMT')).toBe(0);
  });
});

describe('retryWithBackoff with an abort signal', () => {
  it('ends a pending wait at once and makes no further attempt', async () => {
    const controller = new AbortController();
    const error = new Error('transient');
    const fn = vi.fn<() => Promise<string>>().mockRejectedValue(error);
    const startedAt = Date.now();
    setTimeout(() => controller.abort(), 20);

    await expect(
      retryWithBackoff(fn, {
        maxRetries: 3,
        baseDelayMs: 10_000,
        isRetryable: () => true,
        signal: controller.signal,
      }),
    ).rejects.toBe(error);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(Date.now() - startedAt).toBeLessThan(2000);
  });
});
