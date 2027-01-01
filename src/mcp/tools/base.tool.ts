import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ZodRawShape, ZodType } from 'zod';

import { DocumentLoaderError } from '../../document/loader';
import { P7mUnwrapError } from '../../document/p7m.unwrapper';
import { PdfRenderError } from '../../document/pdf.renderer';
import { XmlParseError } from '../../document/xml.parser';
import { VisionProviderError } from '../../providers/vision.provider';
import {
  documentInputOrPartsSchema,
  ocrProviderSchema,
  type DocumentInputOrParts,
  type ExtractionOutputBase,
  type OcrProviderName,
} from '../../schemas/base.schema';
import { ExtractionError } from '../../services/extraction-strategy';
import type { ExtractionService } from '../../services/extraction.service';

interface StableToolError {
  readonly code: string;
  readonly message: string;
}

// Every known error type already carries a stable code and a message that
// was written to be safe for clients (see the respective error classes);
// anything unrecognized is collapsed into a single generic error so an
// unexpected internal failure can never leak details to the client.
function mapErrorToStableError(error: unknown): StableToolError {
  if (
    error instanceof DocumentLoaderError ||
    error instanceof PdfRenderError ||
    error instanceof VisionProviderError ||
    error instanceof ExtractionError ||
    error instanceof XmlParseError ||
    error instanceof P7mUnwrapError
  ) {
    return { code: error.code, message: error.message };
  }
  return {
    code: 'internal_error',
    message: 'an unexpected error occurred while processing the document',
  };
}

export interface ExtractionToolConfig<T extends ExtractionOutputBase> {
  readonly name: string;
  readonly description: string;
  /** Raw shape used for MCP tool registration / JSON Schema derivation. */
  readonly outputShape: ZodRawShape;
  /** The same schema, used for the actual Zod validation inside the engine. */
  readonly outputSchema: ZodType<T>;
  readonly systemPrompt: string;
  readonly extractionService: ExtractionService;
  readonly identifyingFields?: readonly string[];
  readonly postProcess?: (result: T) => T;
  /** Cross-page rule applied right before the merge (see ExtractionOptions). */
  readonly reconcilePages?: (pages: readonly T[]) => T[];
  /**
   * Tool-supplied deterministic mapper for XML/.p7m input (see
   * ParserExtractionStrategy). Tools that never intend to accept that
   * input simply omit it.
   */
  readonly parseStructuredDocument?: (documentBytes: Buffer) => unknown;
  /**
   * Tool-supplied mapper for the OCR-transcription path (see
   * ParserExtractionStrategy's structured-document counterpart above):
   * required only when the deployment is configured with a
   * transcription-only OCR provider such as IONOS/LightOnOCR.
   */
  readonly parseOcrText?: (rawText: string) => unknown;
}

/**
 * Registers a generic extraction tool on an McpServer. This is the shared
 * plumbing every extract_* tool (extract_demographics, extract_invoice,
 * future extract_identity_card/extract_receipt/...) delegates to: it
 * declares the document input contract, wires the call to
 * ExtractionService, and translates the result (or a typed error) into
 * structuredContent. No business logic lives here or in any concrete tool
 * file - it is all in ExtractionService.
 *
 * `document` accepts either a single object or a non-empty array of parts
 * (e.g. fronte/retro of an ID or business card) - see
 * documentInputOrPartsSchema and ExtractionService.extractStructuredData.
 * The optional `provider` picks the OCR/vision backend for that one call,
 * falling back to the deployment's default (OCR_PROVIDER) when omitted.
 * Every tool registered through this function gets both for free.
 */
// The MCP SDK's `registerTool` is generic over the exact Zod raw shapes of
// both the input and output schema, inferred from the config object. Feeding
// it our document discriminated union together with a generic (T-parameterized)
// output shape pushes TypeScript's structural comparisons past its
// type-instantiation depth limit (TS2589) - a known pain point when wrapping
// this SDK method in another generic function. Narrowing the call through
// this explicit, hand-written signature keeps `document` and the return
// value fully typed for us while sidestepping the SDK's own runaway
// generic inference; the runtime call is unchanged.
type RegisterExtractionTool = (
  name: string,
  config: { description: string; inputSchema: ZodRawShape; outputSchema: ZodRawShape },
  cb: (args: {
    document: DocumentInputOrParts;
    provider?: OcrProviderName;
  }) => Promise<CallToolResult>,
) => void;

// Left optional rather than given a Zod `.default()`: the fallback is the
// deployment's own OCR_PROVIDER, which this layer does not know (and must
// not know - it would mean reading config outside env.ts). Resolving
// `undefined` is ExtractionService's job.
const providerInputSchema = ocrProviderSchema
  .optional()
  .describe("OCR/vision backend to use for this call. Omit to use the server's default provider.");

export function registerExtractionTool<T extends ExtractionOutputBase>(
  server: McpServer,
  config: ExtractionToolConfig<T>,
): void {
  const registerTool = server.registerTool.bind(server) as unknown as RegisterExtractionTool;
  registerTool(
    config.name,
    {
      description: config.description,
      inputSchema: { document: documentInputOrPartsSchema, provider: providerInputSchema },
      outputSchema: config.outputShape,
    },
    async ({ document, provider }): Promise<CallToolResult> => {
      try {
        const result = await config.extractionService.extractStructuredData(
          document,
          config.systemPrompt,
          config.outputSchema,
          config.name,
          {
            provider,
            identifyingFields: config.identifyingFields,
            postProcess: config.postProcess,
            reconcilePages: config.reconcilePages,
            parseStructuredDocument: config.parseStructuredDocument,
            parseOcrText: config.parseOcrText,
          },
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result) }],
          structuredContent: result,
        };
      } catch (error) {
        const stableError = mapErrorToStableError(error);
        return {
          content: [{ type: 'text', text: JSON.stringify(stableError) }],
          isError: true,
        };
      }
    },
  );
}
