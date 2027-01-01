import { afterEach, describe, expect, it, vi } from 'vitest';

import { IonosOcrProvider } from '../../../src/providers/ionos.provider';
import { VisionProviderError } from '../../../src/providers/vision.provider';
import type { VisionExtractionRequest } from '../../../src/providers/vision.provider';

const BASE_URL = 'https://openai.inference.de-txl.ionos.com/v1';
const TOKEN = 'test-token';
const MODEL = 'lightonai/LightOnOCR-2-1B';

const MAX_TOKENS = 16384;

function provider(timeoutMs = 5000): IonosOcrProvider {
  return new IonosOcrProvider(BASE_URL, TOKEN, MODEL, timeoutMs, MAX_TOKENS);
}

const request: VisionExtractionRequest = {
  systemPrompt: 'ignored by a transcription-only model',
  image: { data: Buffer.from([1, 2, 3]), mimeType: 'image/png' },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function mockFetch(implementation: (input: string, init: RequestInit) => Promise<Response>) {
  const spy = vi.fn(implementation);
  vi.stubGlobal('fetch', spy);
  return spy;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('IonosOcrProvider', () => {
  it('declares a text output format, so the engine parses markdown rather than JSON', () => {
    expect(provider().outputFormat).toBe('text');
  });

  it('rejects a transcription cut short by the token budget', async () => {
    // Left unchecked this is worse than on the JSON path: the text parser
    // would read the surviving half and return a partially empty record
    // with no error at all, so the operator would never know why fields
    // are missing.
    mockFetch(() =>
      Promise.resolve(
        jsonResponse({
          choices: [{ message: { content: '# Fattura\n\nprima riga' }, finish_reason: 'length' }],
        }),
      ),
    );

    await expect(provider().extract(request)).rejects.toMatchObject({
      code: 'output_truncated',
    });
  });

  it('accepts a transcription that finished normally', async () => {
    mockFetch(() =>
      Promise.resolve(
        jsonResponse({
          choices: [{ message: { content: '# Fattura' }, finish_reason: 'stop' }],
        }),
      ),
    );

    await expect(provider().extract(request)).resolves.toEqual({ rawText: '# Fattura' });
  });

  it('posts the image as a data URI to the OpenAI-compatible endpoint and returns the transcription', async () => {
    const spy = mockFetch(() =>
      Promise.resolve(jsonResponse({ choices: [{ message: { content: '# Fattura\n\ntesto' } }] })),
    );

    const result = await provider().extract(request);

    expect(result.rawText).toBe('# Fattura\n\ntesto');
    const [url, init] = spy.mock.calls[0]!;
    expect(url).toBe(`${BASE_URL}/chat/completions`);
    const headers = init.headers as Record<string, string>;
    expect(headers['authorization']).toBe(`Bearer ${TOKEN}`);
    const body: unknown = JSON.parse(init.body as string);
    expect(body).toMatchObject({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      temperature: 0,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image_url',
              image_url: {
                url: `data:image/png;base64,${Buffer.from([1, 2, 3]).toString('base64')}`,
              },
            },
            { type: 'text' },
          ],
        },
      ],
    });
  });

  it('reads a content-parts array, as some OpenAI-compatible gateways return', async () => {
    mockFetch(() =>
      Promise.resolve(
        jsonResponse({
          choices: [
            {
              message: {
                content: [
                  { type: 'text', text: 'riga uno' },
                  { type: 'text', text: ' riga due' },
                ],
              },
            },
          ],
        }),
      ),
    );

    await expect(provider().extract(request)).resolves.toEqual({ rawText: 'riga uno riga due' });
  });

  it.each([
    [429, 'rate_limited'],
    [503, 'unavailable'],
    [500, 'unavailable'],
    [400, 'invalid_request'],
    [401, 'invalid_request'],
    [408, 'timeout'],
  ])('maps HTTP %i to the stable error code %s', async (status, expected) => {
    mockFetch(() => Promise.resolve(jsonResponse({ error: 'nope' }, status)));

    await expect(provider().extract(request)).rejects.toMatchObject({
      name: 'VisionProviderError',
      code: expected,
    });
  });

  it('maps an aborted request to a timeout', async () => {
    mockFetch(() => {
      const error = new Error('The operation was aborted due to timeout');
      error.name = 'TimeoutError';
      return Promise.reject(error);
    });

    await expect(provider().extract(request)).rejects.toMatchObject({ code: 'timeout' });
  });

  it('maps a connection failure to unavailable, so the caller retries it', async () => {
    mockFetch(() => Promise.reject(new TypeError('fetch failed')));

    await expect(provider().extract(request)).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('rejects an empty transcription instead of returning it as a result', async () => {
    mockFetch(() => Promise.resolve(jsonResponse({ choices: [{ message: { content: '   ' } }] })));

    await expect(provider().extract(request)).rejects.toBeInstanceOf(VisionProviderError);
  });

  it('never puts the API token or the endpoint into the thrown error', async () => {
    mockFetch(() => Promise.resolve(jsonResponse({ error: 'boom' }, 500)));

    await expect(provider().extract(request)).rejects.toSatisfy((error: unknown) => {
      const serialized = JSON.stringify({
        message: (error as Error).message,
        stack: (error as Error).stack ?? '',
      });
      return !serialized.includes(TOKEN) && !serialized.includes('ionos.com');
    });
  });
});

describe('IonosOcrProvider Retry-After', () => {
  it.each([429, 503])('exposes the wait requested with HTTP %i', async (status) => {
    mockFetch(() =>
      Promise.resolve(new Response('{}', { status, headers: { 'Retry-After': '7' } })),
    );
    await expect(provider().extract(request)).rejects.toMatchObject({ retryAfterMs: 7000 });
  });
});

describe('IonosOcrProvider abort', () => {
  it('interrupts the HTTP call in progress', async () => {
    const controller = new AbortController();
    mockFetch(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          controller.abort();
        }),
    );
    await expect(
      provider().extract({ ...request, signal: controller.signal }),
    ).rejects.toBeInstanceOf(VisionProviderError);
  });
});
