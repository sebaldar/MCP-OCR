export interface RetryOptions {
  /** Maximum number of retry attempts beyond the initial call. */
  readonly maxRetries: number;
  readonly baseDelayMs?: number;
  /** Only errors this predicate accepts trigger a retry; anything else is rethrown immediately. */
  readonly isRetryable: (error: unknown) => boolean;
  /**
   * How long the failed service asked to wait before the next attempt
   * (`Retry-After`), if it did. See MAX_RETRY_AFTER_TOTAL_MS for the limit.
   */
  readonly retryAfterMs?: (error: unknown) => number | undefined;
  /** Invoked right before each retry's backoff sleep, with the 1-based attempt number that is about to run. */
  readonly onRetry?: (attempt: number, error: unknown) => void;
  /** Injectable for tests, so retry delays never actually elapse in the test suite. */
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Once aborted, no further attempt is made and a pending wait ends at once. */
  readonly signal?: AbortSignal;
}

const DEFAULT_BASE_DELAY_MS = 200;

/**
 * Total time one call may spend on waits requested by the service. The
 * client is holding an HTTP request open (the reverse proxy gives up after
 * 70s), so a longer wait is reported as a failure right away: retrying
 * sooner than asked would only be rejected again.
 */
export const MAX_RETRY_AFTER_TOTAL_MS = 20_000;

/** Parses a `Retry-After` header: delay in seconds, or an HTTP date. */
export function parseRetryAfter(value: string | null | undefined): number | undefined {
  const header = value?.trim();
  if (!header) {
    return undefined;
  }
  if (/^\d+(?:\.\d+)?$/.test(header)) {
    return Number(header) * 1000;
  }
  const date = header.endsWith('GMT') ? Date.parse(header) : Number.NaN;
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', finish, { once: true });
  });
}

/**
 * Retries `fn` with exponential backoff and full jitter, per docs/SPEC.md
 * ("RETRY"): applied only to errors the caller marks as transient via
 * `isRetryable` (timeout / HTTP 429 / HTTP 503 from the vision provider),
 * up to `maxRetries` additional attempts beyond the first. Any other error
 * - or exhausting the retry budget - propagates to the caller unchanged.
 * A wait requested by the service extends the backoff, never shortens it.
 */
export async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const sleep = options.sleep ?? defaultSleep;

  let attempt = 0;
  let retryAfterBudgetMs = MAX_RETRY_AFTER_TOTAL_MS;
  for (;;) {
    try {
      return await fn();
    } catch (error) {
      if (
        options.signal?.aborted ||
        attempt >= options.maxRetries ||
        !options.isRetryable(error)
      ) {
        throw error;
      }
      const requestedMs = options.retryAfterMs?.(error) ?? 0;
      if (requestedMs > retryAfterBudgetMs) {
        throw error;
      }
      retryAfterBudgetMs -= requestedMs;
      attempt += 1;
      options.onRetry?.(attempt, error);
      const exponential = baseDelayMs * 2 ** (attempt - 1);
      const jitter = Math.random() * baseDelayMs;
      await sleep(Math.max(exponential + jitter, requestedMs), options.signal);
      if (options.signal?.aborted) {
        throw error;
      }
    }
  }
}
