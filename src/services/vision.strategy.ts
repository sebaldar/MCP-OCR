import type { LoadedDocument } from '../document/loader';
import type { PdfRenderer } from '../document/pdf.renderer';
import type {
  VisionImage,
  VisionImageMimeType,
  VisionProvider,
} from '../providers/vision.provider';
import { isVisionImageMimeType, VisionProviderError } from '../providers/vision.provider';
import type { ExtractionOutputBase, SupportedMimeType } from '../schemas/base.schema';
import { retryWithBackoff } from '../utils/retry';
import { sanitizeText } from '../utils/sanitize';
import { ExtractionError } from './extraction-strategy';
import type { ExtractionStrategy, ExtractionStrategyContext } from './extraction-strategy';

const CODE_FENCE_PATTERN = /^```(?:json)?\s*([\s\S]*?)\s*```$/;

function extractJsonPayload(rawText: string): string {
  const sanitized = sanitizeText(rawText);
  const fenceMatch = CODE_FENCE_PATTERN.exec(sanitized);
  return fenceMatch ? fenceMatch[1]! : sanitized;
}

function parseJson(rawText: string): unknown {
  try {
    return JSON.parse(extractJsonPayload(rawText));
  } catch (error) {
    throw new ExtractionError('invalid_json', 'vision provider returned invalid JSON', {
      cause: error,
    });
  }
}

/**
 * Transcription-only OCR path: the provider returned the page as markdown,
 * so the tool's own text parser is what recovers the fields. A tool that
 * did not supply one cannot be served by such a provider - failing loudly
 * here beats sending prose to `safeParse` and reporting it as a schema
 * violation.
 */
function parseOcrText<T extends ExtractionOutputBase>(
  rawText: string,
  context: ExtractionStrategyContext<T>,
): unknown {
  if (!context.parseOcrText) {
    throw new ExtractionError(
      'missing_ocr_text_parser',
      'this tool cannot be used with a transcription-only OCR provider',
    );
  }
  return context.parseOcrText(rawText);
}

// The vision provider's own error taxonomy already distinguishes transient
// failures (timeout / HTTP 429 / HTTP 503) from non-transient ones (bad
// request, unknown), per its "retry orchestration is applied by the
// caller" contract - so this is the only place that needs to know which
// codes are worth retrying.
function isRetryableVisionError(error: unknown): boolean {
  return (
    error instanceof VisionProviderError &&
    (error.code === 'timeout' || error.code === 'rate_limited' || error.code === 'unavailable')
  );
}

// Unreachable in normal operation: ExtractionService only ever routes
// image/* and application/pdf (after rendering) mime types to this
// strategy - see its `selectStrategy`. Kept as an explicit guard so a
// future routing bug fails loudly with a clear error instead of silently
// sending non-image bytes to the vision provider as if they were a photo.
function assertVisionImageMimeType(mimeType: SupportedMimeType): VisionImageMimeType {
  if (isVisionImageMimeType(mimeType)) {
    return mimeType;
  }
  throw new ExtractionError(
    'unsupported_mime_type_for_tool',
    `mime type ${mimeType} cannot be processed as an image`,
  );
}

/**
 * The original OCR/Vision pipeline (PDF rendering -> vision provider call,
 * with retry -> JSON parsing -> Zod validation), one page at a time.
 */
export class VisionExtractionStrategy implements ExtractionStrategy {
  constructor(
    private readonly pdfRenderer: PdfRenderer,
    private readonly visionProvider: VisionProvider,
    private readonly maxRetries: number,
  ) {}

  async extractPages<T extends ExtractionOutputBase>(
    loaded: readonly LoadedDocument[],
    context: ExtractionStrategyContext<T>,
  ): Promise<T[]> {
    const images = await this.buildImages(loaded, context.signal);
    const pageResults: T[] = [];
    for (const image of images) {
      // Pages are processed sequentially on purpose, to bound concurrent
      // calls to the vision provider.
      const page = await this.extractPage(image, context);
      pageResults.push(page);
    }
    return pageResults;
  }

  // Each part independently expands into its own "pages" (a PDF renders to
  // several; an image is already exactly one) and all of them are
  // flattened into a single ordered sequence. This is how a PDF's pages
  // and a multi-part submission (e.g. fronte/retro) end up going through
  // the exact same per-page extraction + merge pipeline below.
  private async buildImages(
    loaded: readonly LoadedDocument[],
    signal?: AbortSignal,
  ): Promise<VisionImage[]> {
    const imagesByPart = await Promise.all(
      loaded.map((part) => this.buildImagesForPart(part, signal)),
    );
    return imagesByPart.flat();
  }

  private async buildImagesForPart(
    part: LoadedDocument,
    signal?: AbortSignal,
  ): Promise<VisionImage[]> {
    if (part.mimeType === 'application/pdf') {
      return this.pdfRenderer.render(part.data, signal);
    }
    return [{ data: part.data, mimeType: assertVisionImageMimeType(part.mimeType) }];
  }

  private async extractPage<T extends ExtractionOutputBase>(
    image: VisionImage,
    context: ExtractionStrategyContext<T>,
  ): Promise<T> {
    const { rawText } = await retryWithBackoff(
      () =>
        this.visionProvider.extract({
          systemPrompt: context.systemPrompt,
          image,
          signal: context.signal,
        }),
      {
        maxRetries: this.maxRetries,
        signal: context.signal,
        isRetryable: isRetryableVisionError,
        retryAfterMs: (error) =>
          error instanceof VisionProviderError ? error.retryAfterMs : undefined,
        onRetry: () => {
          context.onRetry(1);
        },
      },
    );
    const parsed =
      this.visionProvider.outputFormat === 'text'
        ? parseOcrText(rawText, context)
        : parseJson(rawText);

    const result = context.schema.safeParse(parsed);
    if (!result.success) {
      throw new ExtractionError(
        'schema_validation_failed',
        'extraction output failed schema validation',
        { cause: result.error },
      );
    }

    return result.data;
  }
}
