import type { LoadedDocument } from '../document/loader';
import { unwrapP7m } from '../document/p7m.unwrapper';
import type { ExtractionOutputBase } from '../schemas/base.schema';
import { detectXmlOrP7mMimeType } from '../utils/mime';
import { ExtractionError } from './extraction-strategy';
import type { ExtractionStrategy, ExtractionStrategyContext } from './extraction-strategy';

/**
 * Deterministic extraction for documents that are already structured data
 * (XML, optionally wrapped in a PKCS#7/.p7m signature envelope) rather than
 * a visual document to OCR. There is no generic "XML to any schema"
 * mapping - unlike the vision path, where the prompt+schema pair alone let
 * the model produce any shape, a deterministic parser has to know the
 * concrete document format (e.g. FatturaPA) it is reading. Each tool that
 * wants this strategy supplies its own mapper via
 * `ExtractionStrategyContext.parseStructuredDocument`; this class stays
 * unaware of any specific document schema, so it needs no changes to
 * support a future second structured format.
 */
export class ParserExtractionStrategy implements ExtractionStrategy {
  // Everything here is synchronous CPU work (no I/O), but the strategy
  // contract must behave like the vision strategy - every failure surfaces
  // as a rejected promise, never a synchronous throw - so callers can treat
  // both implementations identically. Wrapping in Promise.resolve().then()
  // gets that for free without a meaningless `await`.
  extractPages<T extends ExtractionOutputBase>(
    loaded: readonly LoadedDocument[],
    context: ExtractionStrategyContext<T>,
  ): Promise<T[]> {
    return Promise.resolve().then(() => {
      // Unreachable in normal operation: ExtractionService only allows a
      // multi-part submission when every part is an image mime type, which
      // always routes to VisionExtractionStrategy instead - see its
      // `selectStrategy`. A structured document (XML/.p7m) is read as a
      // single unit and never has more than one part.
      if (loaded.length !== 1) {
        throw new ExtractionError(
          'mixed_or_unsupported_document_parts',
          'structured documents (XML/.p7m) do not support multiple parts',
        );
      }
      const document = loaded[0]!;

      if (!context.parseStructuredDocument) {
        throw new ExtractionError(
          'unsupported_mime_type_for_tool',
          `mime type ${document.mimeType} is not supported by this tool`,
        );
      }

      const xmlBytes = this.resolveXmlBytes(document);
      const raw = context.parseStructuredDocument(xmlBytes);

      const result = context.schema.safeParse(raw);
      if (!result.success) {
        throw new ExtractionError(
          'schema_validation_failed',
          'extraction output failed schema validation',
          { cause: result.error },
        );
      }

      // A structured document is read as a whole, not page by page: there
      // is exactly one "page" result, which MergeService returns as-is.
      return [result.data];
    });
  }

  private resolveXmlBytes(loaded: LoadedDocument): Buffer {
    if (loaded.mimeType !== 'application/pkcs7-mime') {
      return loaded.data;
    }

    const unwrapped = unwrapP7m(loaded.data);
    if (detectXmlOrP7mMimeType(unwrapped) !== 'application/xml') {
      throw new ExtractionError(
        'unsupported_mime_type_for_tool',
        'the PKCS#7 envelope does not contain XML content',
      );
    }
    return unwrapped;
  }
}
