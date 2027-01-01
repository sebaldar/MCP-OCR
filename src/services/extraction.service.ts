import { randomUUID } from 'node:crypto';
import type { ZodType } from 'zod';

import type { DocumentLoader } from '../document/loader';
import { isVisionImageMimeType } from '../providers/vision.provider';
import type {
  DocumentInputOrParts,
  ExtractionOutputBase,
  OcrProviderName,
  SupportedMimeType,
} from '../schemas/base.schema';
import { sha256Hex } from '../utils/hash';
import type { Logger } from '../utils/logger';
import { ExtractionError } from './extraction-strategy';
import type { ExtractionStrategy } from './extraction-strategy';
import type { MergeService } from './merge.service';

export interface ExtractionOptions<T> {
  /**
   * OCR/vision backend chosen by the caller in the tool input. Unlike every
   * other field here this one is request-scoped, not tool configuration:
   * when omitted, the deployment's default provider is used. A provider
   * the deployment has no credentials for is rejected with a stable
   * 'provider_not_configured' error.
   */
  readonly provider?: OcrProviderName;
  /**
   * Field names (dot-notation for nested fields) whose divergent, non-null
   * values across pages should produce an explicit warning during merge.
   * Left empty, the merge is fully generic with no special-cased fields.
   */
  readonly identifyingFields?: readonly string[];
  /**
   * Optional per-schema hook applied to each page's validated result
   * before merging (e.g. field normalization and domain-validator
   * warnings). Keeps ExtractionService itself schema-agnostic.
   */
  readonly postProcess?: (result: T) => T;
  /**
   * Optional per-schema hook applied to all the pages together, after
   * `postProcess` and right before merging, for rules that need to compare
   * pages with each other. Must return at least one page.
   */
  readonly reconcilePages?: (pages: readonly T[]) => T[];
  /**
   * Tool-supplied deterministic mapper used only when the loaded document
   * turns out to be XML or a .p7m envelope (see ParserExtractionStrategy).
   * Tools that never intend to accept that input simply omit it: the mime
   * type is then rejected for that tool instead of silently mishandled.
   */
  readonly parseStructuredDocument?: (documentBytes: Buffer) => unknown;
  /**
   * Tool-supplied mapper used only when the configured vision provider is a
   * transcription-only OCR (`outputFormat: 'text'`), to recover the fields
   * from the markdown it returns. Tools that omit it simply cannot be
   * served by such a provider, and say so with a clear error.
   */
  readonly parseOcrText?: (rawText: string) => unknown;
}

// Only the error's class name is logged (e.g. "ExtractionError"), never its
// message or cause: messages may echo provider/validation details that
// should stay out of logs per docs/SPEC.md ("LOGGING").
function outcomeOf(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown_error';
}

function isStructuredDocumentMimeType(mimeType: SupportedMimeType): boolean {
  return mimeType === 'application/xml' || mimeType === 'application/pkcs7-mime';
}

/**
 * Runs `work` for at most `timeoutMs`. On expiry the signal is aborted, so
 * downloads, poppler processes and provider calls stop, and the caller gets
 * 'extraction_timeout' right away even if some step is slow to react.
 */
async function withDeadline<T>(
  timeoutMs: number,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      // Rejected before aborting, so this error wins over the ones that
      // the interrupted steps are about to raise.
      reject(
        new ExtractionError(
          'extraction_timeout',
          'the document took too long to process: try again with fewer pages',
        ),
      );
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([work(controller.signal), expired]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The generic extraction engine described in docs/SPEC.md: given a
 * document, a system prompt and a Zod schema, it returns a validated,
 * typed object. `extract_demographics` (and any future extract_invoice,
 * extract_receipt, ...) is just this engine called with a different
 * prompt and schema - this class has no knowledge of any specific
 * extraction domain.
 *
 * How the document is actually turned into per-page results is delegated
 * to an `ExtractionStrategy`, chosen from the loaded document's mime type:
 * visual documents (image/PDF) go through `VisionExtractionStrategy`,
 * XML/.p7m documents go through `ParserExtractionStrategy`. This class
 * only knows *that* the two exist, never how either one works.
 *
 * There is one vision strategy per configured OCR provider, since each
 * wraps a different `VisionProvider`: the caller may name one per request
 * and the rest of the pipeline (PDF rendering, retry, merge, validation)
 * is identical either way. Which providers exist is decided at startup
 * from the credentials present in the environment - see
 * createVisionProviders in mcp/server.ts.
 */
export class ExtractionService {
  constructor(
    private readonly documentLoader: DocumentLoader,
    private readonly visionStrategies: ReadonlyMap<OcrProviderName, ExtractionStrategy>,
    private readonly defaultProvider: OcrProviderName,
    private readonly parserStrategy: ExtractionStrategy,
    private readonly mergeService: MergeService,
    private readonly maxDocumentParts: number,
    private readonly extractionTimeoutMs: number,
    private readonly logger: Logger,
  ) {}

  async extractStructuredData<T extends ExtractionOutputBase>(
    document: DocumentInputOrParts,
    systemPrompt: string,
    schema: ZodType<T>,
    toolName: string,
    options: ExtractionOptions<T> = {},
  ): Promise<T> {
    // One call to this method is one "request" for logging purposes, per
    // docs/SPEC.md ("LOGGING"): the server is stateless, so there is no
    // broader session to correlate against.
    const requestId = randomUUID();
    const startedAt = Date.now();
    let retryCount = 0;
    let documentHash: string | undefined;

    try {
      const parts = Array.isArray(document) ? document : [document];
      if (parts.length > this.maxDocumentParts) {
        throw new ExtractionError(
          'too_many_document_parts',
          `document has ${String(parts.length)} parts, exceeding the maximum of ${String(this.maxDocumentParts)}`,
        );
      }

      const result = await withDeadline(this.extractionTimeoutMs, async (signal) => {
        const loaded = await Promise.all(
          parts.map((part) => this.documentLoader.load(part, signal)),
        );
        documentHash = sha256Hex(Buffer.concat(loaded.map((part) => part.data)));

        // Multiple parts (e.g. fronte/retro) only make sense as several
        // photos of the same physical document: a PDF already has its own
        // multi-page mechanism, and a structured document (XML/.p7m) is
        // inherently a single unit - see ParserExtractionStrategy.
        if (loaded.length > 1 && !loaded.every((part) => isVisionImageMimeType(part.mimeType))) {
          throw new ExtractionError(
            'mixed_or_unsupported_document_parts',
            'multiple document parts are only supported when every part is an image',
          );
        }

        const strategy = this.selectStrategy(loaded[0]!.mimeType, options.provider);
        const pageResults = await strategy.extractPages(loaded, {
          systemPrompt,
          schema,
          parseStructuredDocument: options.parseStructuredDocument,
          parseOcrText: options.parseOcrText,
          onRetry: (count) => {
            retryCount += count;
          },
          signal,
        });

        const processedResults = pageResults.map((page) =>
          options.postProcess ? options.postProcess(page) : page,
        );
        const reconciledResults = options.reconcilePages
          ? options.reconcilePages(processedResults)
          : processedResults;
        return this.mergeService.merge(reconciledResults, options.identifyingFields ?? []);
      });

      this.logger.info({
        requestId,
        documentHash,
        tool: toolName,
        outcome: 'success',
        durationMs: Date.now() - startedAt,
        retryCount,
      });

      return result;
    } catch (error) {
      this.logger.error({
        requestId,
        documentHash,
        tool: toolName,
        outcome: outcomeOf(error),
        durationMs: Date.now() - startedAt,
        retryCount,
      });
      throw error;
    }
  }

  // The requested provider is only consulted for documents that actually
  // reach a provider: an XML/.p7m document is parsed deterministically, so
  // naming a provider for it is harmless and simply has no effect.
  private selectStrategy(
    mimeType: SupportedMimeType,
    provider: OcrProviderName | undefined,
  ): ExtractionStrategy {
    if (isStructuredDocumentMimeType(mimeType)) {
      return this.parserStrategy;
    }
    const selected = provider ?? this.defaultProvider;
    const strategy = this.visionStrategies.get(selected);
    if (!strategy) {
      // Naming a provider the deployment holds no credentials for is a
      // client mistake, not an internal failure: the message says which
      // provider is unavailable and never why (credentials are never
      // mentioned to the client).
      throw new ExtractionError(
        'provider_not_configured',
        `the OCR provider "${selected}" is not available on this server`,
      );
    }
    return strategy;
  }
}
