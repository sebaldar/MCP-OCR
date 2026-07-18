import { createHash, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

export interface AuthResult {
  readonly authenticated: boolean;
}

/**
 * Abstraction over "how a request proves who it is", so a future OAuth 2.1
 * strategy (per the MCP spec) can be added alongside/instead of the bearer
 * token strategy without touching the transport layer. Only the bearer
 * strategy is implemented for now (see docs/SPEC.md, SICUREZZA section).
 */
export interface AuthStrategy {
  authenticate(req: Request): AuthResult | Promise<AuthResult>;
}

const BEARER_PREFIX = 'Bearer ';

export function extractBearerToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (!header || !header.startsWith(BEARER_PREFIX)) {
    return undefined;
  }
  const token = header.slice(BEARER_PREFIX.length).trim();
  return token.length > 0 ? token : undefined;
}

// Hashing both sides to a fixed-length digest before comparing avoids
// crypto.timingSafeEqual's requirement that both buffers have equal
// length (naively comparing raw, variable-length tokens would either
// throw on a length mismatch or require an unsafe length check first).
function timingSafeEqualStrings(a: string, b: string): boolean {
  const hashA = createHash('sha256').update(a).digest();
  const hashB = createHash('sha256').update(b).digest();
  return timingSafeEqual(hashA, hashB);
}

export class BearerAuthStrategy implements AuthStrategy {
  constructor(private readonly expectedToken: string) {}

  authenticate(req: Request): AuthResult {
    const provided = extractBearerToken(req);
    if (!provided) {
      return { authenticated: false };
    }
    return { authenticated: timingSafeEqualStrings(provided, this.expectedToken) };
  }
}

/**
 * Requests without a valid token receive a bare 401 with no further
 * detail, per docs/SPEC.md ("nessun dettaglio").
 */
export function createBearerAuthMiddleware(strategy: AuthStrategy): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    void Promise.resolve(strategy.authenticate(req)).then((result) => {
      if (!result.authenticated) {
        res.status(401).json({ error: 'unauthorized' });
        return;
      }
      next();
    });
  };
}
