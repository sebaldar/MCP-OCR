import { z } from 'zod';

export const SUPPORTED_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
  'application/xml',
  'application/pkcs7-mime',
] as const;

export const mimeTypeSchema = z.enum(SUPPORTED_MIME_TYPES);

export type SupportedMimeType = z.infer<typeof mimeTypeSchema>;

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

export const base64DocumentSchema = z.object({
  type: z.literal('base64'),
  data: z
    .string()
    .min(1, 'base64 data must not be empty')
    .refine((value) => BASE64_PATTERN.test(value), 'data must be valid base64'),
  mimeType: mimeTypeSchema,
});

export const urlDocumentSchema = z.object({
  type: z.literal('url'),
  url: z
    .string()
    .url('url must be a valid URL')
    .refine(
      (value) => value.toLowerCase().startsWith('https://'),
      'only the https scheme is allowed',
    ),
});

// Network-level SSRF protections (DNS resolution, private IP blocking,
// redirect blocking) are enforced by the document loader, not by this
// schema: Zod validates shape and scheme only.
const rawDocumentInputSchema = z.discriminatedUnion('type', [
  base64DocumentSchema,
  urlDocumentSchema,
]);

export type DocumentInput = z.infer<typeof rawDocumentInputSchema>;
export type Base64Document = z.infer<typeof base64DocumentSchema>;
export type UrlDocument = z.infer<typeof urlDocumentSchema>;

// Annotated with the plain inferred type (instead of leaving the concrete
// ZodDiscriminatedUnion<...> generic exposed) so consumers that embed this
// schema inside another generic (e.g. the MCP SDK's registerTool shape
// inference) don't force TS to structurally compare the full nested
// ZodEffects/ZodDiscriminatedUnion generic chain, which blows past the
// compiler's type-instantiation depth limit (TS2589).
export const documentInputSchema: z.ZodType<DocumentInput> = rawDocumentInputSchema;

// "document" also accepts an array of parts (e.g. fronte/retro of an ID or
// business card): each part is still a single, ordinary DocumentInput, so
// DocumentInput/documentInputSchema above stay unchanged and keep meaning
// exactly what they always meant - one document. This wider type/schema is
// used only where "one submission, possibly several image parts" is the
// actual contract (the MCP tool parameter, ExtractionService), never by
// DocumentLoader, which only ever loads one part at a time.
export type DocumentInputOrParts = DocumentInput | DocumentInput[];

// Defensive upper bound only, to reject an absurd payload before it is
// even parsed further. The real, configurable limit (MAX_DOCUMENT_PARTS)
// is enforced at runtime by ExtractionService - same split already used
// for MAX_FILE_SIZE_MB/MAX_PDF_PAGES: this schema validates shape, not
// business limits (see docs/SPEC.md, "VALIDAZIONE"). env.ts's
// MAX_DOCUMENT_PARTS validation is capped to this same value at startup,
// so the two limits can never silently disagree.
const MAX_SCHEMA_DOCUMENT_PARTS = 20;

export const documentInputOrPartsSchema: z.ZodType<DocumentInputOrParts> = z.union([
  documentInputSchema,
  z.array(documentInputSchema).min(1).max(MAX_SCHEMA_DOCUMENT_PARTS),
]);

/**
 * The OCR/vision backends a request may be served by. This list is part of
 * the tool input contract (the caller may name one per request) *and* of
 * the server configuration (OCR_PROVIDER names the default), so it lives
 * here, next to the other input schemas, and config/env.ts reuses it rather
 * than declaring a second enum that could drift.
 *
 * `anthropic` is a frontier vision model returning JSON directly; `ionos`
 * is an EU-hosted transcription-only OCR whose markdown is parsed
 * server-side. XML/.p7m documents never reach either one.
 */
export const OCR_PROVIDER_NAMES = ['anthropic', 'ionos'] as const;

export const ocrProviderSchema = z.enum(OCR_PROVIDER_NAMES);

export type OcrProviderName = z.infer<typeof ocrProviderSchema>;

export const confidenceSchema = z.number().min(0).max(1);

export const warningsSchema = z.array(z.string());

// Generic map field -> confidence, shared by every extraction schema so the
// engine (and future extract_* specializations) stays schema-agnostic.
export const confidenceFieldsSchema = z.record(z.string(), confidenceSchema);

export const extractionOutputBaseSchema = z.object({
  confidence: confidenceSchema,
  confidence_fields: confidenceFieldsSchema,
  warnings: warningsSchema,
});

export type ExtractionOutputBase = z.infer<typeof extractionOutputBaseSchema>;
