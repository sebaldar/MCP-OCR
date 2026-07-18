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
export function isVisionImageMimeType(mimeType: SupportedMimeType): mimeType is VisionImageMimeType {
  return mimeType === 'image/jpeg' || mimeType === 'image/png' || mimeType === 'image/webp';
}

export interface VisionImage {
  readonly data: Buffer;
  readonly mimeType: VisionImageMimeType;
}

export interface VisionExtractionRequest {
  readonly systemPrompt: string;
  readonly image: VisionImage;
}

export interface VisionExtractionResult {
  readonly rawText: string;
}

// Stable, provider-agnostic error taxonomy. Every VisionProvider
// implementation must translate its own SDK/HTTP errors into one of these
// codes, so that retry orchestration (applied by the caller) never needs
// to know which concrete provider is in use.
export type VisionProviderErrorCode =
  'timeout' | 'rate_limited' | 'unavailable' | 'invalid_request' | 'unknown';

export class VisionProviderError extends Error {
  readonly code: VisionProviderErrorCode;

  constructor(code: VisionProviderErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'VisionProviderError';
    this.code = code;
  }
}

export interface VisionProvider {
  extract(request: VisionExtractionRequest): Promise<VisionExtractionResult>;
}
