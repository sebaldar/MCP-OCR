import { EventEmitter } from 'node:events';
import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http';
import type { Mock } from 'vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }));
vi.mock('node:https', () => ({ request: vi.fn() }));

import { lookup as lookupImport } from 'node:dns/promises';
import { request as requestImport } from 'node:https';

import type { DocumentLoaderError } from '../../../src/document/loader';
import {
  isBlockedAddress,
  isBlockedIPv4,
  isBlockedIPv6,
  UrlLoader,
} from '../../../src/document/url.loader';

interface ResolvedAddress {
  readonly address: string;
  readonly family: number;
}

// `dns.lookup` is overloaded (single result vs. `{ all: true }` array); the
// loader only ever calls the array form, so the mock is narrowed to that one
// signature instead of fighting vi.mocked()'s overload resolution.
const lookup = lookupImport as unknown as Mock<
  (hostname: string, options: { all: true }) => Promise<ResolvedAddress[]>
>;
const request = requestImport as unknown as Mock<typeof requestImport>;

const PNG_BODY = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(16),
]);

const PUBLIC_ADDRESS = { address: '93.184.216.34', family: 4 };

interface FakeResponse extends EventEmitter {
  statusCode: number;
  headers: Record<string, string>;
  resume: () => void;
  destroy: () => void;
}

interface FakeRequest extends EventEmitter {
  end: () => void;
  destroy: () => void;
}

function makeFakeResponse(statusCode: number, headers: Record<string, string> = {}): FakeResponse {
  const res = new EventEmitter() as FakeResponse;
  res.statusCode = statusCode;
  res.headers = headers;
  res.resume = () => undefined;
  res.destroy = () => undefined;
  return res;
}

/** Registers one canned https.request response for the next call. */
function mockNextResponse(statusCode: number, headers: Record<string, string>, body?: Buffer): void {
  request.mockImplementationOnce((...args: unknown[]) => {
    const callback = args.find((arg): arg is (res: IncomingMessage) => void => typeof arg === 'function');
    const req = new EventEmitter() as FakeRequest;
    req.end = () => {
      const res = makeFakeResponse(statusCode, headers);
      callback?.(res as unknown as IncomingMessage);
      queueMicrotask(() => {
        if (body) {
          res.emit('data', body);
        }
        res.emit('end');
      });
    };
    req.destroy = () => undefined;
    return req as unknown as ClientRequest;
  });
}

describe('isBlockedIPv4', () => {
  it.each([
    ['10.0.0.1', true],
    ['192.168.1.1', true],
    ['172.16.5.5', true],
    ['127.0.0.1', true],
    ['169.254.169.254', true], // cloud metadata endpoint
    ['0.0.0.0', true],
    ['8.8.8.8', false],
    ['93.184.216.34', false],
  ])('classifies %s as blocked=%s', (ip, expected) => {
    expect(isBlockedIPv4(ip)).toBe(expected);
  });
});

describe('isBlockedIPv6', () => {
  it.each([
    ['::1', true],
    ['::', true],
    ['fe80::1', true],
    ['fc00::1', true],
    ['::ffff:127.0.0.1', true], // IPv4-mapped loopback
    ['2001:4860:4860::8888', false],
  ])('classifies %s as blocked=%s', (ip, expected) => {
    expect(isBlockedIPv6(ip)).toBe(expected);
  });
});

describe('isBlockedAddress', () => {
  it('dispatches to the IPv4 checker for IPv4 addresses', () => {
    expect(isBlockedAddress('10.0.0.1')).toBe(true);
    expect(isBlockedAddress('8.8.8.8')).toBe(false);
  });

  it('dispatches to the IPv6 checker for IPv6 addresses', () => {
    expect(isBlockedAddress('::1')).toBe(true);
  });
});

describe('UrlLoader', () => {
  beforeEach(() => {
    lookup.mockReset();
    request.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('pins the vetted address in both callback shapes net.connect may request', async () => {
    lookup.mockResolvedValue([PUBLIC_ADDRESS]);
    mockNextResponse(200, {}, PNG_BODY);
    await new UrlLoader(1024 * 1024, 5000).load({ type: 'url', url: 'https://example.com/a.png' });

    const options = request.mock.calls[0]![0] as unknown as RequestOptions;
    const callback = vi.fn();
    // Node >= 20 (autoSelectFamily) passes `all: true` and needs an array.
    options.lookup!('example.com', { all: true }, callback);
    expect(callback).toHaveBeenLastCalledWith(null, [PUBLIC_ADDRESS]);

    options.lookup!('example.com', {}, callback);
    expect(callback).toHaveBeenLastCalledWith(null, PUBLIC_ADDRESS.address, PUBLIC_ADDRESS.family);
  });

  it('aborts the download when the caller runs out of time', async () => {
    lookup.mockResolvedValue([PUBLIC_ADDRESS]);
    mockNextResponse(200, {}, PNG_BODY);
    const controller = new AbortController();
    await new UrlLoader(1024 * 1024, 5000).load(
      { type: 'url', url: 'https://example.com/a.png' },
      controller.signal,
    );

    const { signal } = request.mock.calls[0]![0] as unknown as RequestOptions;
    expect(signal?.aborted).toBe(false);
    controller.abort();
    expect(signal?.aborted).toBe(true);
  });

  it('rejects a non-https URL before any network activity', async () => {
    const loader = new UrlLoader(1024 * 1024, 5000);

    await expect(loader.load({ type: 'url', url: 'http://example.com/doc.png' })).rejects.toEqual(
      expect.objectContaining({ code: 'ssrf_blocked' } satisfies Partial<DocumentLoaderError>),
    );
    expect(lookup).not.toHaveBeenCalled();
  });

  it('blocks a URL whose hostname resolves only to a private address', async () => {
    lookup.mockResolvedValue([{ address: '10.0.0.5', family: 4 }]);
    const loader = new UrlLoader(1024 * 1024, 5000);

    await expect(loader.load({ type: 'url', url: 'https://internal.example/doc.png' })).rejects.toEqual(
      expect.objectContaining({ code: 'ssrf_blocked' } satisfies Partial<DocumentLoaderError>),
    );
  });

  it('blocks a hostname resolving to a mix of public and private addresses', () => {
    lookup.mockResolvedValue([PUBLIC_ADDRESS, { address: '169.254.169.254', family: 4 }]);
    const loader = new UrlLoader(1024 * 1024, 5000);

    return expect(
      loader.load({ type: 'url', url: 'https://decoy.example/doc.png' }),
    ).rejects.toEqual(expect.objectContaining({ code: 'ssrf_blocked' } satisfies Partial<DocumentLoaderError>));
  });

  it('maps a DNS resolution failure to an unreachable error', async () => {
    lookup.mockRejectedValue(new Error('ENOTFOUND'));
    const loader = new UrlLoader(1024 * 1024, 5000);

    await expect(loader.load({ type: 'url', url: 'https://nowhere.example/doc.png' })).rejects.toEqual(
      expect.objectContaining({ code: 'unreachable' } satisfies Partial<DocumentLoaderError>),
    );
  });

  it('maps an empty DNS result to an unreachable error', async () => {
    lookup.mockResolvedValue([]);
    const loader = new UrlLoader(1024 * 1024, 5000);

    await expect(loader.load({ type: 'url', url: 'https://empty-dns.example/doc.png' })).rejects.toEqual(
      expect.objectContaining({ code: 'unreachable' } satisfies Partial<DocumentLoaderError>),
    );
  });

  it('downloads and detects the MIME type of a document served by a public address', async () => {
    lookup.mockResolvedValue([PUBLIC_ADDRESS]);
    mockNextResponse(200, {}, PNG_BODY);
    const loader = new UrlLoader(1024 * 1024, 5000);

    const result = await loader.load({ type: 'url', url: 'https://public.example/doc.png' });

    expect(result.mimeType).toBe('image/png');
    expect(result.data.equals(PNG_BODY)).toBe(true);
  });

  it('rejects with too_large when the content-length header exceeds the limit', async () => {
    lookup.mockResolvedValue([PUBLIC_ADDRESS]);
    mockNextResponse(200, { 'content-length': String(1024 * 1024 * 5) });
    const loader = new UrlLoader(1024, 5000);

    await expect(loader.load({ type: 'url', url: 'https://big.example/doc.png' })).rejects.toEqual(
      expect.objectContaining({ code: 'too_large' } satisfies Partial<DocumentLoaderError>),
    );
  });

  it('rejects with too_large when streamed bytes exceed the limit and no content-length was announced', async () => {
    lookup.mockResolvedValue([PUBLIC_ADDRESS]);
    mockNextResponse(200, {}, Buffer.alloc(2048));
    const loader = new UrlLoader(1024, 5000);

    await expect(loader.load({ type: 'url', url: 'https://stream-big.example/doc.png' })).rejects.toEqual(
      expect.objectContaining({ code: 'too_large' } satisfies Partial<DocumentLoaderError>),
    );
  });

  it('rejects with unreachable on a non-2xx HTTP status', async () => {
    lookup.mockResolvedValue([PUBLIC_ADDRESS]);
    mockNextResponse(404, {});
    const loader = new UrlLoader(1024 * 1024, 5000);

    await expect(loader.load({ type: 'url', url: 'https://missing.example/doc.png' })).rejects.toEqual(
      expect.objectContaining({ code: 'unreachable' } satisfies Partial<DocumentLoaderError>),
    );
  });

  it('rejects with empty_document when the download succeeds with zero bytes', async () => {
    lookup.mockResolvedValue([PUBLIC_ADDRESS]);
    mockNextResponse(200, {}, Buffer.alloc(0));
    const loader = new UrlLoader(1024 * 1024, 5000);

    await expect(loader.load({ type: 'url', url: 'https://empty-body.example/doc.png' })).rejects.toEqual(
      expect.objectContaining({ code: 'empty_document' } satisfies Partial<DocumentLoaderError>),
    );
  });

  it('follows a redirect but still blocks it if the target resolves to a private address', async () => {
    lookup.mockImplementation((hostname: string) => {
      if (hostname === 'public.example') {
        return Promise.resolve([PUBLIC_ADDRESS]);
      }
      return Promise.resolve([{ address: '192.168.0.10', family: 4 }]);
    });
    mockNextResponse(302, { location: 'https://internal.example/secret.png' });
    const loader = new UrlLoader(1024 * 1024, 5000);

    await expect(loader.load({ type: 'url', url: 'https://public.example/doc.png' })).rejects.toEqual(
      expect.objectContaining({ code: 'ssrf_blocked' } satisfies Partial<DocumentLoaderError>),
    );
  });

  it('follows a same-target redirect to a successful download', async () => {
    lookup.mockResolvedValue([PUBLIC_ADDRESS]);
    mockNextResponse(302, { location: 'https://public.example/final.png' });
    mockNextResponse(200, {}, PNG_BODY);
    const loader = new UrlLoader(1024 * 1024, 5000);

    const result = await loader.load({ type: 'url', url: 'https://public.example/doc.png' });
    expect(result.mimeType).toBe('image/png');
  });

  it('gives up after too many redirects', async () => {
    lookup.mockResolvedValue([PUBLIC_ADDRESS]);
    for (let i = 0; i < 10; i += 1) {
      mockNextResponse(302, { location: 'https://public.example/again.png' });
    }
    const loader = new UrlLoader(1024 * 1024, 5000);

    await expect(loader.load({ type: 'url', url: 'https://public.example/doc.png' })).rejects.toEqual(
      expect.objectContaining({ code: 'unreachable' } satisfies Partial<DocumentLoaderError>),
    );
  });

  it('aborts and rejects with download_timeout once the configured timeout elapses', async () => {
    vi.useFakeTimers();
    lookup.mockResolvedValue([PUBLIC_ADDRESS]);
    request.mockImplementationOnce((...args: unknown[]) => {
      const options = args[0] as { signal: AbortSignal };
      const req = new EventEmitter() as FakeRequest;
      req.end = () => undefined;
      req.destroy = () => undefined;
      options.signal.addEventListener('abort', () => {
        req.emit('error', new Error('aborted'));
      });
      return req as unknown as ClientRequest;
    });
    const loader = new UrlLoader(1024 * 1024, 1000);

    const pending = expect(
      loader.load({ type: 'url', url: 'https://slow.example/doc.png' }),
    ).rejects.toEqual(expect.objectContaining({ code: 'download_timeout' } satisfies Partial<DocumentLoaderError>));

    await vi.advanceTimersByTimeAsync(1500);
    await pending;
  });
});
