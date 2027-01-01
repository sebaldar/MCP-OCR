import * as https from 'node:https';
import { isIPv6 } from 'node:net';
import * as dns from 'node:dns/promises';

import type { UrlDocument } from '../schemas/base.schema';
import { detectMimeType } from '../utils/mime';
import type { LoadedDocument, UrlDocumentLoader } from './loader';
import { DocumentLoaderError } from './loader';

const MAX_REDIRECTS = 5;

const BLOCKED_IPV4_CIDRS = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
] as const;

function ipv4ToInt(ip: string): number {
  const octets = ip.split('.').map(Number);
  return ((octets[0]! << 24) | (octets[1]! << 16) | (octets[2]! << 8) | octets[3]!) >>> 0;
}

function isIPv4InCidr(ip: string, cidr: string): boolean {
  const [range, bitsStr] = cidr.split('/');
  const bits = Number(bitsStr);
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipv4ToInt(ip) & mask) === (ipv4ToInt(range!) & mask);
}

export function isBlockedIPv4(ip: string): boolean {
  return BLOCKED_IPV4_CIDRS.some((cidr) => isIPv4InCidr(ip, cidr));
}

export function isBlockedIPv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::1' || normalized === '::') {
    return true; // loopback / unspecified
  }
  if (/^fe[89ab][0-9a-f]:/.test(normalized)) {
    return true; // link-local fe80::/10
  }
  if (/^f[cd][0-9a-f]{2}:/.test(normalized)) {
    return true; // unique local fc00::/7
  }
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(normalized);
  if (mapped) {
    return isBlockedIPv4(mapped[1]!);
  }
  return false;
}

export function isBlockedAddress(address: string): boolean {
  return isIPv6(address) ? isBlockedIPv6(address) : isBlockedIPv4(address);
}

// Resolves the hostname ourselves and rejects the whole result if ANY
// candidate address is private/loopback/link-local/metadata, rather than
// only the one that ends up being used. This avoids trusting DNS answers
// that mix a public decoy with a private target.
async function resolveAndVet(hostname: string): Promise<{ address: string; family: number }> {
  let addresses;
  try {
    addresses = await dns.lookup(hostname, { all: true });
  } catch (error) {
    throw new DocumentLoaderError('unreachable', 'unable to resolve document url', {
      cause: error,
    });
  }

  if (addresses.length === 0) {
    throw new DocumentLoaderError('unreachable', 'unable to resolve document url');
  }

  if (addresses.some((candidate) => isBlockedAddress(candidate.address))) {
    throw new DocumentLoaderError('ssrf_blocked', 'document url resolves to a blocked address');
  }

  const [first] = addresses;
  return { address: first!.address, family: first!.family };
}

interface FetchOptions {
  readonly timeoutMs: number;
  readonly maxBytes: number;
  readonly signal?: AbortSignal;
}

function fetchWithProtections(
  url: string,
  options: FetchOptions,
  redirectsLeft: number = MAX_REDIRECTS,
): Promise<Buffer> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:') {
    return Promise.reject(
      new DocumentLoaderError('ssrf_blocked', 'only the https scheme is allowed'),
    );
  }

  return resolveAndVet(parsed.hostname).then(
    ({ address, family }) =>
      new Promise<Buffer>((resolve, reject) => {
        let settled = false;
        const settleReject = (error: Error): void => {
          if (!settled) {
            settled = true;
            reject(error);
          }
        };

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), options.timeoutMs);

        const req = https.request(
          {
            hostname: parsed.hostname,
            port: parsed.port ? Number(parsed.port) : 443,
            path: `${parsed.pathname}${parsed.search}`,
            method: 'GET',
            servername: parsed.hostname,
            signal: options.signal
              ? AbortSignal.any([controller.signal, options.signal])
              : controller.signal,
            // Pin the connection to the address we already vetted above,
            // instead of letting Node re-resolve DNS at connect time
            // (which would reopen a DNS-rebinding SSRF window). Since
            // Node 20 (autoSelectFamily) net.connect asks for `all: true`
            // and then requires an array of addresses.
            lookup: (_hostname, lookupOptions, callback) => {
              if (lookupOptions.all) {
                callback(null, [{ address, family }]);
                return;
              }
              callback(null, address, family);
            },
          },
          (res) => {
            const status = res.statusCode ?? 0;

            if (status >= 300 && status < 400 && res.headers.location) {
              res.resume();
              clearTimeout(timer);
              if (redirectsLeft <= 0) {
                settleReject(new DocumentLoaderError('unreachable', 'too many redirects'));
                return;
              }
              const nextUrl = new URL(res.headers.location, parsed).toString();
              resolve(fetchWithProtections(nextUrl, options, redirectsLeft - 1));
              return;
            }

            if (status < 200 || status >= 300) {
              res.resume();
              settleReject(
                new DocumentLoaderError(
                  'unreachable',
                  `document url responded with status ${String(status)}`,
                ),
              );
              return;
            }

            const contentLength = res.headers['content-length'];
            if (contentLength && Number(contentLength) > options.maxBytes) {
              res.destroy();
              settleReject(
                new DocumentLoaderError('too_large', 'document exceeds the maximum allowed size'),
              );
              return;
            }

            const chunks: Buffer[] = [];
            let total = 0;

            res.on('data', (chunk: Buffer) => {
              total += chunk.length;
              if (total > options.maxBytes) {
                settleReject(
                  new DocumentLoaderError('too_large', 'document exceeds the maximum allowed size'),
                );
                req.destroy();
                return;
              }
              chunks.push(chunk);
            });

            res.on('end', () => {
              clearTimeout(timer);
              if (!settled) {
                settled = true;
                resolve(Buffer.concat(chunks));
              }
            });

            res.on('error', (error) => {
              clearTimeout(timer);
              settleReject(
                new DocumentLoaderError('unreachable', 'error while downloading document', {
                  cause: error,
                }),
              );
            });
          },
        );

        req.on('error', (error) => {
          clearTimeout(timer);
          if (controller.signal.aborted) {
            settleReject(
              new DocumentLoaderError('download_timeout', 'document download timed out'),
            );
          } else {
            settleReject(
              new DocumentLoaderError('unreachable', 'unable to reach document url', {
                cause: error,
              }),
            );
          }
        });

        req.end();
      }),
  );
}

export class UrlLoader implements UrlDocumentLoader {
  constructor(
    private readonly maxFileSizeBytes: number,
    private readonly downloadTimeoutMs: number,
  ) {}

  async load(input: UrlDocument, signal?: AbortSignal): Promise<LoadedDocument> {
    const data = await fetchWithProtections(input.url, {
      timeoutMs: this.downloadTimeoutMs,
      maxBytes: this.maxFileSizeBytes,
      signal,
    });

    if (data.length === 0) {
      throw new DocumentLoaderError('empty_document', 'downloaded document is empty');
    }

    const mimeType = detectMimeType(data);
    if (mimeType === null) {
      throw new DocumentLoaderError('unsupported_mime_type', 'document mime type is not supported');
    }

    return { data, mimeType };
  }
}
