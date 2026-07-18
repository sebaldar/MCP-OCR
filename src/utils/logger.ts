import pino from 'pino';
import type { Logger, LoggerOptions } from 'pino';

export type { Logger };

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/**
 * Creates the process-wide Pino logger. Per docs/SPEC.md ("LOGGING"), only
 * request-id, document hash, tool name, outcome, duration and retry count
 * may ever be passed as log fields - callers must never log API keys,
 * auth tokens, document bytes/base64, full document URLs or extracted
 * personal data.
 */
export function createLogger(level: LogLevel): Logger {
  const options: LoggerOptions = { level };
  return pino(options);
}
