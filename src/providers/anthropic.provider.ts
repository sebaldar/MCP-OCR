import Anthropic from '@anthropic-ai/sdk';

import type {
  VisionExtractionRequest,
  VisionExtractionResult,
  VisionProvider,
} from './vision.provider';
import { VisionProviderError } from './vision.provider';
import { parseRetryAfter } from '../utils/retry';

const USER_INSTRUCTION =
  'Extract the data from the attached image following the system instructions exactly.';

function mapAnthropicError(error: unknown): VisionProviderError {
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return new VisionProviderError('timeout', 'vision provider request timed out', {
      cause: error,
    });
  }
  // Any other connection failure (reset, DNS, refused) is transient too.
  if (error instanceof Anthropic.APIConnectionError) {
    return new VisionProviderError('unavailable', 'vision provider is unreachable', {
      cause: error,
    });
  }
  if (error instanceof Anthropic.APIError && error.status === 408) {
    return new VisionProviderError('timeout', 'vision provider request timed out', {
      cause: error,
    });
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new VisionProviderError('rate_limited', 'vision provider rate limit exceeded', {
      cause: error,
      retryAfterMs: parseRetryAfter(error.headers?.['retry-after']),
    });
  }
  // The SDK does not expose a dedicated 503 class: any 5xx status,
  // including 503 Service Unavailable, surfaces as InternalServerError.
  if (error instanceof Anthropic.InternalServerError) {
    return new VisionProviderError('unavailable', 'vision provider is temporarily unavailable', {
      cause: error,
      retryAfterMs: parseRetryAfter(error.headers?.['retry-after']),
    });
  }
  if (error instanceof Anthropic.APIError) {
    return new VisionProviderError('invalid_request', 'vision provider rejected the request', {
      cause: error,
    });
  }
  return new VisionProviderError('unknown', 'vision provider request failed', { cause: error });
}

// The only Anthropic-specific piece of the system: everything else
// (ExtractionService, MergeService, tools, schemas) depends solely on the
// VisionProvider interface, so this class can be swapped for an
// OpenAI/Gemini/Ollama/Mistral implementation without touching the core.
export class AnthropicVisionProvider implements VisionProvider {
  constructor(
    private readonly client: Anthropic,
    private readonly model: string,
    private readonly requestTimeoutMs: number,
    private readonly maxOutputTokens: number,
  ) {}

  async extract(request: VisionExtractionRequest): Promise<VisionExtractionResult> {
    try {
      const response = await this.client.messages.create(
        {
          model: this.model,
          max_tokens: this.maxOutputTokens,
          system: request.systemPrompt,
          messages: [
            {
              role: 'user',
              content: [
                {
                  type: 'image',
                  source: {
                    type: 'base64',
                    media_type: request.image.mimeType,
                    data: request.image.data.toString('base64'),
                  },
                },
                {
                  type: 'text',
                  text: USER_INSTRUCTION,
                },
              ],
            },
          ],
        },
        // The SDK retries twice by default, which would multiply with the
        // retries VisionExtractionStrategy already applies (MAX_RETRIES).
        { timeout: this.requestTimeoutMs, maxRetries: 0, signal: request.signal },
      );

      // Checked before the text is even assembled: a truncated answer is
      // usually still parseable-looking prose or a JSON object missing its
      // closing braces, and letting it reach JSON.parse would report a
      // budget problem as a malformed-model problem.
      if (response.stop_reason === 'max_tokens') {
        throw new VisionProviderError(
          'output_truncated',
          'the extraction output exceeded the configured token budget and was cut off',
        );
      }

      const rawText = response.content
        .filter((block): block is Anthropic.TextBlock => block.type === 'text')
        .map((block) => block.text)
        .join('')
        .trim();

      if (rawText.length === 0) {
        throw new VisionProviderError('unknown', 'vision provider returned no text content');
      }

      return { rawText };
    } catch (error) {
      if (error instanceof VisionProviderError) {
        throw error;
      }
      throw mapAnthropicError(error);
    }
  }
}
