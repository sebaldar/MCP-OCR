import Anthropic from '@anthropic-ai/sdk';
import type { default as AnthropicClient } from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';

import { AnthropicVisionProvider } from '../../../src/providers/anthropic.provider';
import { VisionProviderError } from '../../../src/providers/vision.provider';

function makeClient(create: (...args: unknown[]) => Promise<unknown>): AnthropicClient {
  return { messages: { create } } as unknown as AnthropicClient;
}

const IMAGE = { data: Buffer.from([1, 2, 3, 4]), mimeType: 'image/png' as const };
const MAX_TOKENS = 16384;

describe('AnthropicVisionProvider', () => {
  it('returns the concatenated, trimmed text content on success', async () => {
    const create = vi.fn().mockResolvedValue({
      content: [
        { type: 'text', text: '  {"a":1} ' },
        { type: 'tool_use', id: 'x', name: 'y', input: {} },
        { type: 'text', text: 'rest' },
      ],
    });
    const provider = new AnthropicVisionProvider(makeClient(create), 'claude-vision', 30000, MAX_TOKENS);

    const result = await provider.extract({ systemPrompt: 'system', image: IMAGE });

    expect(result.rawText).toBe('{"a":1} rest');
  });

  it('calls the SDK with the model, system prompt, base64 image and per-request timeout', async () => {
    const create = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
    const provider = new AnthropicVisionProvider(makeClient(create), 'claude-vision', 12345, MAX_TOKENS);

    await provider.extract({ systemPrompt: 'be careful', image: IMAGE });

    expect(create).toHaveBeenCalledTimes(1);
    const [body, options] = create.mock.calls[0] as [
      { model: string; system: string; messages: unknown[] },
      { timeout: number; maxRetries: number },
    ];
    expect(body.model).toBe('claude-vision');
    expect(body.system).toBe('be careful');
    expect(options).toEqual({ timeout: 12345, maxRetries: 0 });
  });

  it('passes the configured output token budget to the SDK', async () => {
    const create = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
    const provider = new AnthropicVisionProvider(makeClient(create), 'claude-vision', 30000, 12000);

    await provider.extract({ systemPrompt: 'x', image: IMAGE });

    const [body] = create.mock.calls[0] as [{ max_tokens: number }];
    expect(body.max_tokens).toBe(12000);
  });

  it('reports a budget-truncated answer as output_truncated, not as usable text', async () => {
    // The model answered, and what it produced looks like the beginning of
    // a valid result - which is exactly why this must not reach the JSON
    // parser: half an object would be reported as a malformed model.
    const create = vi.fn().mockResolvedValue({
      stop_reason: 'max_tokens',
      content: [{ type: 'text', text: '{"ragione_sociale":"ACME","righe":[{"desc' }],
    });
    const provider = new AnthropicVisionProvider(makeClient(create), 'claude-vision', 30000, MAX_TOKENS);

    await expect(provider.extract({ systemPrompt: 'x', image: IMAGE })).rejects.toMatchObject({
      code: 'output_truncated',
    });
  });

  it('does not mistake a normally completed answer for a truncated one', async () => {
    const create = vi.fn().mockResolvedValue({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: '{"a":1}' }],
    });
    const provider = new AnthropicVisionProvider(makeClient(create), 'claude-vision', 30000, MAX_TOKENS);

    await expect(provider.extract({ systemPrompt: 'x', image: IMAGE })).resolves.toEqual({
      rawText: '{"a":1}',
    });
  });

  it('throws unknown when the response contains no text content', async () => {
    const create = vi.fn().mockResolvedValue({ content: [] });
    const provider = new AnthropicVisionProvider(makeClient(create), 'claude-vision', 30000, MAX_TOKENS);

    await expect(provider.extract({ systemPrompt: 'x', image: IMAGE })).rejects.toMatchObject({
      code: 'unknown',
    });
  });

  it('maps APIConnectionTimeoutError to a timeout VisionProviderError', async () => {
    const create = vi.fn().mockRejectedValue(new Anthropic.APIConnectionTimeoutError());
    const provider = new AnthropicVisionProvider(makeClient(create), 'claude-vision', 30000, MAX_TOKENS);

    await expect(provider.extract({ systemPrompt: 'x', image: IMAGE })).rejects.toMatchObject({
      code: 'timeout',
    });
  });

  it('maps RateLimitError to a rate_limited VisionProviderError', async () => {
    const create = vi
      .fn()
      .mockRejectedValue(new Anthropic.RateLimitError(429, {}, 'too many requests', undefined));
    const provider = new AnthropicVisionProvider(makeClient(create), 'claude-vision', 30000, MAX_TOKENS);

    await expect(provider.extract({ systemPrompt: 'x', image: IMAGE })).rejects.toMatchObject({
      code: 'rate_limited',
    });
  });

  it('maps a 5xx InternalServerError (including 503) to an unavailable VisionProviderError', async () => {
    const create = vi
      .fn()
      .mockRejectedValue(new Anthropic.InternalServerError(503, {}, 'unavailable', undefined));
    const provider = new AnthropicVisionProvider(makeClient(create), 'claude-vision', 30000, MAX_TOKENS);

    await expect(provider.extract({ systemPrompt: 'x', image: IMAGE })).rejects.toMatchObject({
      code: 'unavailable',
    });
  });

  // These go through the real SDK client, so they also cover the retries it
  // performs on its own: the retry budget belongs to the caller alone.
  it.each([
    ['HTTP 503', () => Promise.resolve(new Response('{}', { status: 503 })), 'unavailable'],
    ['HTTP 429', () => Promise.resolve(new Response('{}', { status: 429 })), 'rate_limited'],
    ['HTTP 408', () => Promise.resolve(new Response('{}', { status: 408 })), 'timeout'],
    ['a dropped connection', () => Promise.reject(new Error('ECONNRESET')), 'unavailable'],
  ])('makes a single HTTP call on %s and reports it as retryable', async (_label, respond, code) => {
    const fetchStub = vi.fn(respond);
    const client = new Anthropic({ apiKey: 'test-key', fetch: fetchStub });
    const provider = new AnthropicVisionProvider(client, 'claude-vision', 30000, MAX_TOKENS);

    await expect(provider.extract({ systemPrompt: 'x', image: IMAGE })).rejects.toMatchObject({
      code,
    });
    expect(fetchStub).toHaveBeenCalledTimes(1);
  });

  it('maps any other APIError to invalid_request', async () => {
    const create = vi.fn().mockRejectedValue(new Anthropic.APIError(400, {}, 'bad request', undefined));
    const provider = new AnthropicVisionProvider(makeClient(create), 'claude-vision', 30000, MAX_TOKENS);

    await expect(provider.extract({ systemPrompt: 'x', image: IMAGE })).rejects.toMatchObject({
      code: 'invalid_request',
    });
  });

  it('maps a completely unrecognized thrown value to unknown', async () => {
    const create = vi.fn().mockRejectedValue(new Error('something else entirely'));
    const provider = new AnthropicVisionProvider(makeClient(create), 'claude-vision', 30000, MAX_TOKENS);

    await expect(provider.extract({ systemPrompt: 'x', image: IMAGE })).rejects.toMatchObject({
      code: 'unknown',
    });
  });

  it('passes through a VisionProviderError thrown internally without re-wrapping it', async () => {
    const create = vi.fn().mockResolvedValue({ content: [] }); // triggers the internal "no text" error
    const provider = new AnthropicVisionProvider(makeClient(create), 'claude-vision', 30000, MAX_TOKENS);

    let caught: unknown;
    try {
      await provider.extract({ systemPrompt: 'x', image: IMAGE });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(VisionProviderError);
  });
});

describe('AnthropicVisionProvider Retry-After', () => {
  it.each([429, 503])('exposes the wait requested with HTTP %i', async (status) => {
    const client = new Anthropic({
      apiKey: 'test-key',
      fetch: () => Promise.resolve(new Response('{}', { status, headers: { 'Retry-After': '7' } })),
    });
    const provider = new AnthropicVisionProvider(client, 'claude-vision', 30000, MAX_TOKENS);

    await expect(provider.extract({ systemPrompt: 'x', image: IMAGE })).rejects.toMatchObject({
      retryAfterMs: 7000,
    });
  });
});

describe('AnthropicVisionProvider abort', () => {
  it('interrupts the HTTP call in progress', async () => {
    const controller = new AbortController();
    const client = new Anthropic({
      apiKey: 'test-key',
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          controller.abort();
        }),
    });
    const provider = new AnthropicVisionProvider(client, 'claude-vision', 30000, MAX_TOKENS);

    await expect(
      provider.extract({ systemPrompt: 'x', image: IMAGE, signal: controller.signal }),
    ).rejects.toBeInstanceOf(VisionProviderError);
  });
});
