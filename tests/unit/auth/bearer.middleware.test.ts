import { describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import type { Request, Response } from 'express';

import {
  BearerAuthStrategy,
  createBearerAuthMiddleware,
  extractBearerToken,
} from '../../../src/mcp/auth/bearer.middleware';

const TOKEN = 'correct-token-value';

function makeRequest(authorizationHeader: string | undefined): Request {
  return { headers: { authorization: authorizationHeader } } as unknown as Request;
}

interface FakeResponse {
  readonly response: Response;
  readonly status: Mock<(code: number) => Response>;
  readonly json: Mock<(body: unknown) => Response>;
}

// Kept as plain, ungrouped Mock references (rather than reading
// `res.status`/`res.json` back off the cast Response later) so assertions
// never touch a method extracted from an object typed as Express's
// `Response`, which would otherwise look like an unbound-`this` method call.
function makeResponse(): FakeResponse {
  const status = vi.fn<(code: number) => Response>();
  const json = vi.fn<(body: unknown) => Response>();
  const response = { status, json } as unknown as Response;
  status.mockReturnValue(response);
  json.mockReturnValue(response);
  return { response, status, json };
}

describe('extractBearerToken', () => {
  it('extracts the token from a well-formed Authorization header', () => {
    expect(extractBearerToken(makeRequest(`Bearer ${TOKEN}`))).toBe(TOKEN);
  });

  it('returns undefined when the header is missing', () => {
    expect(extractBearerToken(makeRequest(undefined))).toBeUndefined();
  });

  it('returns undefined when the header does not use the Bearer scheme', () => {
    expect(extractBearerToken(makeRequest(`Basic ${TOKEN}`))).toBeUndefined();
  });

  it('returns undefined when the token part is empty', () => {
    expect(extractBearerToken(makeRequest('Bearer '))).toBeUndefined();
  });
});

describe('BearerAuthStrategy', () => {
  const strategy = new BearerAuthStrategy(TOKEN);

  it('authenticates a request with the correct token', () => {
    expect(strategy.authenticate(makeRequest(`Bearer ${TOKEN}`))).toEqual({
      authenticated: true,
    });
  });

  it('rejects a request with an incorrect token', () => {
    expect(strategy.authenticate(makeRequest('Bearer wrong-token'))).toEqual({
      authenticated: false,
    });
  });

  it('rejects a request with no token at all', () => {
    expect(strategy.authenticate(makeRequest(undefined))).toEqual({ authenticated: false });
  });

  it('rejects a token that only differs in length', () => {
    expect(strategy.authenticate(makeRequest('Bearer short'))).toEqual({ authenticated: false });
  });
});

describe('createBearerAuthMiddleware', () => {
  it('calls next() when the strategy authenticates the request', async () => {
    const middleware = createBearerAuthMiddleware(new BearerAuthStrategy(TOKEN));
    const req = makeRequest(`Bearer ${TOKEN}`);
    const { response, status } = makeResponse();
    const next = vi.fn<() => void>();

    middleware(req, response, next);
    await vi.waitFor(() => expect(next).toHaveBeenCalledTimes(1));
    expect(status).not.toHaveBeenCalled();
  });

  it('responds with a bare 401 and no next() call when authentication fails', async () => {
    const middleware = createBearerAuthMiddleware(new BearerAuthStrategy(TOKEN));
    const req = makeRequest(undefined);
    const { response, status, json } = makeResponse();
    const next = vi.fn<() => void>();

    middleware(req, response, next);
    await vi.waitFor(() => expect(status).toHaveBeenCalledWith(401));
    expect(json).toHaveBeenCalledWith({ error: 'unauthorized' });
    expect(next).not.toHaveBeenCalled();
  });

  it('supports an async AuthStrategy', async () => {
    const asyncStrategy = {
      authenticate: () => Promise.resolve({ authenticated: true }),
    };
    const middleware = createBearerAuthMiddleware(asyncStrategy);
    const req = makeRequest(undefined);
    const { response } = makeResponse();
    const next = vi.fn<() => void>();

    middleware(req, response, next);
    await vi.waitFor(() => expect(next).toHaveBeenCalledTimes(1));
  });
});
