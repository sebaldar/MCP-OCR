export interface RetryOptions {
  /** Maximum number of retry attempts beyond the initial call. */
  readonly maxRetries: number;
  readonly baseDelayMs?: number;
  /** Only errors this predicate accepts trigger a retry; anything else is rethrown immediately. */
  readonly isRetryable: (error: unknown) => boolean;
  /** Invoked right before each retry's backoff sleep, with the 1-based attempt number that is about to run. */
  readonly onRetry?: (attempt: number, error: unknown) => void;
  /** Injectable for tests, so retry delays never actually elapse in the test suite. */
  readonly sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_BASE_DELAY_MS = 200;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Retries `fn` with exponential backoff and full jitter, per docs/SPEC.md
 * ("RETRY"): applied only to errors the caller marks as transient via
 * `isRetryable` (timeout / HTTP 429 / HTTP 503 from the vision provider),
 * up to `maxRetries` additional attempts beyond the first. Any other error
 * - or exhausting the retry budget - propagates to the caller unchanged.
 */
export async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const sleep = options.sleep ?? defaultSleep;

  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (error) {
      if (attempt >= options.maxRetries || !options.isRetryable(error)) {
        throw error;
      }
      attempt += 1;
      options.onRetry?.(attempt, error);
      const exponential = baseDelayMs * 2 ** (attempt - 1);
      const jitter = Math.random() * baseDelayMs;
      await sleep(exponential + jitter);
    }
  }
}
