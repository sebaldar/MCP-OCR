import type { ZodType } from 'zod';

import type { LoadedDocument } from '../document/loader';
import type { ExtractionOutputBase } from '../schemas/base.schema';

export type ExtractionErrorCode =
  | 'extraction_timeout'
  | 'invalid_json'
  | 'missing_ocr_text_parser'
  | 'provider_not_configured'
  | 'schema_validation_failed'
  | 'unsupported_mime_type_for_tool'
  | 'too_many_document_parts'
  | 'mixed_or_unsupported_document_parts';

export class ExtractionError extends Error {
  readonly code: ExtractionErrorCode;

  constructor(code: ExtractionErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ExtractionError';
    this.code = code;
  }
}

export interface ExtractionStrategyContext<T extends ExtractionOutputBase> {
  /** Used only by strategies that call a vision provider. */
  readonly systemPrompt: string;
  readonly schema: ZodType<T>;
  /**
   * Tool-supplied deterministic mapper from a structured document's raw
   * bytes (XML, or the XML recovered from a .p7m envelope) to a plain
   * object shaped like `T`, not yet Zod-validated - e.g. extract_invoice's
   * FatturaPA parser. Only ParserExtractionStrategy uses it; tools that
   * never intend to accept XML/P7M input simply omit it, which is what
   * makes those mime types rejected for that tool (see
   * ParserExtractionStrategy).
   */
  readonly parseStructuredDocument?: (documentBytes: Buffer) => unknown;
  /**
   * Tool-supplied mapper from an OCR transcription (markdown) to a plain
   * object shaped like `T`, not yet Zod-validated. Used only by
   * VisionExtractionStrategy, and only when the configured vision provider
   * declares `outputFormat: 'text'` (see VisionProvider): a provider that
   * returns JSON never reaches it. Same opt-in shape as
   * `parseStructuredDocument` above.
   */
  readonly parseOcrText?: (rawText: string) => unknown;
  readonly onRetry: (count: number) => void;
  /** Aborted when the whole extraction runs out of time. */
  readonly signal?: AbortSignal;
}

/**
 * One concrete way of turning a loaded document into per-page results for
 * a given output schema. `ExtractionService` picks an implementation based
 * on the document's mime type (see its `selectStrategy`); every
 * implementation is otherwise unaware of which extract_* tool is calling
 * it, keeping the engine schema-agnostic per docs/SPEC.md.
 *
 * `loaded` is an array because a single submission MAY be composed of
 * several image parts (e.g. fronte/retro of an ID or business card), not
 * just a single document - see docs/SPEC.md's PDF multi-page pipeline,
 * which this generalizes: each part can independently expand into one or
 * more "pages" (a PDF renders to several; an image is already one), all
 * flattened into a single ordered sequence before extraction. Structured
 * documents (XML/.p7m) never have more than one part - ExtractionService
 * only allows multiple parts when every one of them is an image mime type.
 */
export interface ExtractionStrategy {
  extractPages<T extends ExtractionOutputBase>(
    loaded: readonly LoadedDocument[],
    context: ExtractionStrategyContext<T>,
  ): Promise<T[]>;
}
