import Anthropic from '@anthropic-ai/sdk';
import type { default as AnthropicClient } from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';

import { AnthropicVisionProvider } from '../../../src/providers/anthropic.provider';
import { VisionProviderError } from '../../../src/providers/vision.provider';

function makeClient(create: (...args: unknown[]) => Promise<unknown>): AnthropicClient {
  return { messages: { create } } as unknown as AnthropicClient;
}

const IMAGE = { data: Buffer.from([1, 2, 3, 4]), mimeType: 'image/png' as const };

describe('AnthropicVisionProvider', () => {
  it('returns the concatenated, trimmed text content on success', async () => {
    const create = vi.fn().mockResolvedValue({
      content: [
        { type: 'text', text: '  {"a":1} ' },
        { type: 'tool_use', id: 'x', name: 'y', input: {} },
        { type: 'text', text: 'rest' },
      ],
    });
    const provider = new AnthropicVisionProvider(makeClient(create), 'claude-vision', 30000);

    const result = await provider.extract({ systemPrompt: 'system', image: IMAGE });

    expect(result.rawText).toBe('{"a":1} rest');
  });

  it('calls the SDK with the model, system prompt, base64 image and per-request timeout', async () => {
    const create = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
    const provider = new AnthropicVisionProvider(makeClient(create), 'claude-vision', 12345);

    await provider.extract({ systemPrompt: 'be careful', image: IMAGE });

    expect(create).toHaveBeenCalledTimes(1);
    const [body, options] = create.mock.calls[0] as [
      { model: string; system: string; messages: unknown[] },
      { timeout: number },
    ];
    expect(body.model).toBe('claude-vision');
    expect(body.system).toBe('be careful');
    expect(options).toEqual({ timeout: 12345 });
  });

  it('throws unknown when the response contains no text content', async () => {
    const create = vi.fn().mockResolvedValue({ content: [] });
    const provider = new AnthropicVisionProvider(makeClient(create), 'claude-vision', 30000);

    await expect(provider.extract({ systemPrompt: 'x', image: IMAGE })).rejects.toMatchObject({
      code: 'unknown',
    });
  });

  it('maps APIConnectionTimeoutError to a timeout VisionProviderError', async () => {
    const create = vi.fn().mockRejectedValue(new Anthropic.APIConnectionTimeoutError());
    const provider = new AnthropicVisionProvider(makeClient(create), 'claude-vision', 30000);

    await expect(provider.extract({ systemPrompt: 'x', image: IMAGE })).rejects.toMatchObject({
      code: 'timeout',
    });
  });

  it('maps RateLimitError to a rate_limited VisionProviderError', async () => {
    const create = vi
      .fn()
      .mockRejectedValue(new Anthropic.RateLimitError(429, {}, 'too many requests', undefined));
    const provider = new AnthropicVisionProvider(makeClient(create), 'claude-vision', 30000);

    await expect(provider.extract({ systemPrompt: 'x', image: IMAGE })).rejects.toMatchObject({
      code: 'rate_limited',
    });
  });

  it('maps a 5xx InternalServerError (including 503) to an unavailable VisionProviderError', async () => {
    const create = vi
      .fn()
      .mockRejectedValue(new Anthropic.InternalServerError(503, {}, 'unavailable', undefined));
    const provider = new AnthropicVisionProvider(makeClient(create), 'claude-vision', 30000);

    await expect(provider.extract({ systemPrompt: 'x', image: IMAGE })).rejects.toMatchObject({
      code: 'unavailable',
    });
  });

  it('maps any other APIError to invalid_request', async () => {
    const create = vi.fn().mockRejectedValue(new Anthropic.APIError(400, {}, 'bad request', undefined));
    const provider = new AnthropicVisionProvider(makeClient(create), 'claude-vision', 30000);

    await expect(provider.extract({ systemPrompt: 'x', image: IMAGE })).rejects.toMatchObject({
      code: 'invalid_request',
    });
  });

  it('maps a completely unrecognized thrown value to unknown', async () => {
    const create = vi.fn().mockRejectedValue(new Error('something else entirely'));
    const provider = new AnthropicVisionProvider(makeClient(create), 'claude-vision', 30000);

    await expect(provider.extract({ systemPrompt: 'x', image: IMAGE })).rejects.toMatchObject({
      code: 'unknown',
    });
  });

  it('passes through a VisionProviderError thrown internally without re-wrapping it', async () => {
    const create = vi.fn().mockResolvedValue({ content: [] }); // triggers the internal "no text" error
    const provider = new AnthropicVisionProvider(makeClient(create), 'claude-vision', 30000);

    let caught: unknown;
    try {
      await provider.extract({ systemPrompt: 'x', image: IMAGE });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(VisionProviderError);
  });
});
