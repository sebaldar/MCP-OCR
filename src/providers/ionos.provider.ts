import type {
  VisionExtractionRequest,
  VisionExtractionResult,
  VisionProvider,
} from './vision.provider';
import { VisionProviderError } from './vision.provider';
import { parseRetryAfter } from '../utils/retry';

// LightOnOCR is a transcription model, not an instruction-following one: it
// has no JSON mode and does not honour a task-specific system prompt. The
// caller's system prompt (which asks for a JSON object) is therefore
// deliberately ignored here - see `outputFormat: 'text'` below, which tells
// the extraction strategy to send this output through the tool's OCR text
// parser instead of JSON.parse.
const OCR_INSTRUCTION =
  'Transcribe every text element of this document to markdown, preserving reading order, labels and table structure. Do not summarize, translate or omit anything.';

interface ChatCompletionResponse {
  readonly choices?: ReadonlyArray<{
    readonly message?: { readonly content?: unknown };
    readonly finish_reason?: unknown;
  }>;
}

// The OpenAI-compatible spelling of Anthropic's `stop_reason: 'max_tokens'`.
// Here a cut transcription is even more insidious than on the JSON path: the
// tool's text parser would happily read the surviving part and return a
// half-empty record with no error at all, so the truncation has to be caught
// where it is still visible.
function isTruncated(payload: unknown): boolean {
  if (!isRecord(payload)) {
    return false;
  }
  const { choices } = payload as ChatCompletionResponse;
  return choices?.[0]?.finish_reason === 'length';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Maps an HTTP status to the provider-agnostic error taxonomy, so retry
 * orchestration in VisionExtractionStrategy stays identical across
 * providers.
 */
function errorForStatus(status: number, retryAfterMs?: number): VisionProviderError {
  if (status === 408 || status === 504) {
    return new VisionProviderError('timeout', 'vision provider request timed out');
  }
  if (status === 429) {
    return new VisionProviderError('rate_limited', 'vision provider rate limit exceeded', {
      retryAfterMs,
    });
  }
  if (status >= 500) {
    return new VisionProviderError('unavailable', 'vision provider is temporarily unavailable', {
      retryAfterMs,
    });
  }
  return new VisionProviderError('invalid_request', 'vision provider rejected the request');
}

// The response body is never included in the thrown error: it may echo
// request content, and provider errors must not leak document data or
// endpoint details into logs or client responses.
function mapTransportError(error: unknown): VisionProviderError {
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
    return new VisionProviderError('timeout', 'vision provider request timed out', {
      cause: error,
    });
  }
  return new VisionProviderError('unavailable', 'vision provider is unreachable', { cause: error });
}

/**
 * OCR provider backed by the IONOS AI Model Hub (EU-hosted,
 * OpenAI-compatible `/chat/completions` API).
 *
 * Unlike AnthropicVisionProvider this returns a markdown transcription
 * rather than JSON: the model is roughly 1/30 of the cost of a frontier
 * vision model but cannot be asked for structured output, so the fields are
 * recovered downstream by the tool's OCR text parser (see
 * src/document/text.parser.ts). That trade-off - cheaper, lower recall,
 * unrecognized fields left empty for an operator - is the reason this
 * provider exists.
 *
 * Implemented on global `fetch` (Node >= 18) rather than an OpenAI SDK, so
 * no dependency is added for one HTTP call.
 */
export class IonosOcrProvider implements VisionProvider {
  readonly outputFormat = 'text' as const;

  constructor(
    private readonly baseUrl: string,
    private readonly apiToken: string,
    private readonly model: string,
    private readonly requestTimeoutMs: number,
    private readonly maxOutputTokens: number,
  ) {}

  async extract(request: VisionExtractionRequest): Promise<VisionExtractionResult> {
    const timeout = AbortSignal.timeout(this.requestTimeoutMs);
    const dataUri = `data:${request.image.mimeType};base64,${request.image.data.toString('base64')}`;

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.apiToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: this.model,
          max_tokens: this.maxOutputTokens,
          // Transcription must be reproducible: no sampling.
          temperature: 0,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'image_url', image_url: { url: dataUri } },
                { type: 'text', text: OCR_INSTRUCTION },
              ],
            },
          ],
        }),
        signal: request.signal ? AbortSignal.any([timeout, request.signal]) : timeout,
      });
    } catch (error) {
      throw mapTransportError(error);
    }

    if (!response.ok) {
      throw errorForStatus(response.status, parseRetryAfter(response.headers.get('retry-after')));
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      throw new VisionProviderError('unknown', 'vision provider returned a malformed response', {
        cause: error,
      });
    }

    if (isTruncated(payload)) {
      throw new VisionProviderError(
        'output_truncated',
        'the extraction output exceeded the configured token budget and was cut off',
      );
    }

    const rawText = readContent(payload);
    if (rawText === null || rawText.length === 0) {
      throw new VisionProviderError('unknown', 'vision provider returned no text content');
    }
    return { rawText };
  }
}

function readContent(payload: unknown): string | null {
  if (!isRecord(payload)) {
    return null;
  }
  const { choices } = payload as ChatCompletionResponse;
  const content = choices?.[0]?.message?.content;
  if (typeof content === 'string') {
    return content.trim();
  }
  // Some OpenAI-compatible gateways return the assistant message as an
  // array of content parts instead of a plain string.
  if (Array.isArray(content)) {
    const text = content
      .map((part) => (isRecord(part) && typeof part['text'] === 'string' ? part['text'] : ''))
      .join('')
      .trim();
    return text.length === 0 ? null : text;
  }
  return null;
}
