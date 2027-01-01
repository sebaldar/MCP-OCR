import type { SupportedMimeType } from '../schemas/base.schema';

// PDF pages have already been rendered to raster images by the time a
// VisionProvider is invoked (see the pipeline: Rendering PDF -> Vision
// Provider), so only raster formats are valid here.
export type VisionImageMimeType = Extract<
  SupportedMimeType,
  'image/jpeg' | 'image/png' | 'image/webp'
>;

// Shared by VisionExtractionStrategy (deciding how to build a VisionImage)
// and ExtractionService (deciding whether a multi-part submission - e.g.
// fronte/retro - is composed of parts it can actually send to a vision
// provider), so the one true list of raster mime types lives in one place.
export function isVisionImageMimeType(
  mimeType: SupportedMimeType,
): mimeType is VisionImageMimeType {
  return mimeType === 'image/jpeg' || mimeType === 'image/png' || mimeType === 'image/webp';
}

export interface VisionImage {
  readonly data: Buffer;
  readonly mimeType: VisionImageMimeType;
}

export interface VisionExtractionRequest {
  readonly systemPrompt: string;
  readonly image: VisionImage;
  /** Aborts the call when the extraction it belongs to runs out of time. */
  readonly signal?: AbortSignal;
}

export interface VisionExtractionResult {
  readonly rawText: string;
}

// Stable, provider-agnostic error taxonomy. Every VisionProvider
// implementation must translate its own SDK/HTTP errors into one of these
// codes, so that retry orchestration (applied by the caller) never needs
// to know which concrete provider is in use.
//
// `output_truncated` is the one code that is not a transport failure: the
// model answered, but ran out of output budget mid-answer. It gets its own
// code because the alternative is reporting a perfectly well-formed but
// half-written JSON object as `invalid_json`, which sends whoever reads the
// error looking for a malformed model instead of a document too dense for
// the configured limit. It is never retryable: the same request would be
// cut at exactly the same place.
export type VisionProviderErrorCode =
  | 'timeout'
  | 'rate_limited'
  | 'unavailable'
  | 'invalid_request'
  | 'output_truncated'
  | 'unknown';

export class VisionProviderError extends Error {
  readonly code: VisionProviderErrorCode;
  /** Wait requested by the provider (`Retry-After`) before trying again. */
  readonly retryAfterMs: number | undefined;

  constructor(
    code: VisionProviderErrorCode,
    message: string,
    options?: { cause?: unknown; retryAfterMs?: number },
  ) {
    super(message, options);
    this.name = 'VisionProviderError';
    this.code = code;
    this.retryAfterMs = options?.retryAfterMs;
  }
}

/**
 * What `rawText` actually contains, which decides how the extraction
 * strategy turns it into a candidate object:
 *
 * - `json`: the model followed the tool's system prompt and returned a JSON
 *   object (optionally fenced) - the original contract.
 * - `text`: the model is a transcription-only OCR (it has no JSON mode and
 *   ignores the system prompt), so `rawText` is the document as markdown
 *   and the tool's OCR text parser must recover the fields from it.
 *
 * Optional, defaulting to `json`, so an implementation that says nothing
 * keeps the historical behaviour.
 */
export type VisionOutputFormat = 'json' | 'text';

export interface VisionProvider {
  readonly outputFormat?: VisionOutputFormat;
  extract(request: VisionExtractionRequest): Promise<VisionExtractionResult>;
}
