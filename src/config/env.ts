import 'dotenv/config';
import { z } from 'zod';

import {
  ocrProviderSchema,
  OCR_PROVIDER_NAMES,
  type OcrProviderName,
} from '../schemas/base.schema';

// dotenv.config() only fills in variables that are not already set, so this
// is a no-op (and safe) when real environment variables are injected
// directly, as in the Docker/production deployment.

function booleanEnvVar(defaultValue: boolean) {
  return z
    .string()
    .optional()
    .transform((value) => (value === undefined ? defaultValue : value.toLowerCase() === 'true'));
}

// http is tolerated only for loopback, so an integration test can point the
// IONOS provider at a local stub. Anywhere else the bearer token would
// travel in clear, so https is mandatory.
const LOOPBACK_HTTP_PATTERN = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i;

function isAcceptableProviderUrl(value: string): boolean {
  return value.toLowerCase().startsWith('https://') || LOOPBACK_HTTP_PATTERN.test(value);
}

/**
 * A credential that only the *other* provider needs. An empty assignment
 * (`ANTHROPIC_API_KEY=` left in .env after switching to OCR_PROVIDER=ionos)
 * means "not set", not "set to the empty string": treating it as a value
 * would fail startup over a variable the running configuration never reads.
 * When the selected provider does need it, the per-provider refinement
 * below still rejects it as missing.
 */
function optionalCredential() {
  return z
    .string()
    .optional()
    .transform((value) => (value === undefined || value.trim().length === 0 ? undefined : value));
}

const baseEnvSchema = z.object({
  /**
   * The DEFAULT vision/OCR backend for image and PDF documents: it serves
   * every request whose tool input does not name a provider explicitly
   * (see ocrProviderSchema and the extract_* tools' `provider` parameter).
   * The other provider stays selectable per request, but only if its own
   * credentials are configured - see createVisionProviders in mcp/server.ts.
   *
   * `ionos` is the default because it is the cost-effective path: an
   * EU-hosted transcription-only OCR (LightOnOCR) whose markdown output is
   * parsed server-side - far cheaper than a frontier vision model, lower
   * recall, unrecognized fields left empty. XML/.p7m documents never reach
   * any provider.
   */
  OCR_PROVIDER: ocrProviderSchema.default('ionos'),

  // Credentials are optional per se and required only for the provider
  // named by OCR_PROVIDER (see the refinement below): an IONOS-only
  // deployment must not be forced to hold an Anthropic key. Filling in a
  // second provider's credentials is what makes that provider selectable
  // from the tool input.
  ANTHROPIC_API_KEY: optionalCredential(),
  VISION_MODEL: optionalCredential(),

  IONOS_BASE_URL: optionalCredential().pipe(
    z
      .string()
      .url()
      .refine(isAcceptableProviderUrl, 'only the https scheme is allowed (except on loopback)')
      .optional(),
  ),
  IONOS_API_TOKEN: optionalCredential(),
  IONOS_OCR_MODEL: optionalCredential(),

  MCP_AUTH_TOKEN: z.string().min(1, 'MCP_AUTH_TOKEN is required'),

  HTTP_PORT: z.coerce.number().int().positive().default(3000),
  TRUST_PROXY: booleanEnvVar(true),

  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60000),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(30),

  MAX_FILE_SIZE_MB: z.coerce.number().int().positive().default(10),
  MAX_PDF_PAGES: z.coerce.number().int().positive().default(10),
  PDF_RENDER_DPI: z.coerce.number().int().positive().default(150),
  // Maximum number of image parts (e.g. fronte/retro of an ID card or
  // business card) accepted in a single `document` array. Applied at
  // runtime by ExtractionService, not by the Zod input schema - same
  // pattern as MAX_FILE_SIZE_MB/MAX_PDF_PAGES. Capped at 20 to match
  // MAX_SCHEMA_DOCUMENT_PARTS in base.schema.ts (the hardcoded shape-only
  // ceiling documentInputOrPartsSchema itself enforces): a value above 20
  // here would never actually take effect, since the schema would reject
  // the request first with a generic error instead of this service's
  // clearer 'too_many_document_parts' - failing fast at startup instead.
  MAX_DOCUMENT_PARTS: z.coerce.number().int().positive().max(20).default(4),

  /**
   * Output token budget for a single provider call (one page). It has to
   * fit the WHOLE extraction result, and the dominant cost is not the
   * document but `confidence_fields`, which grows with every line item of
   * an invoice (righe.0.*, righe.1.*, ...). At 4096 a photographed invoice
   * of ~15 rows was cut mid-object, so the default leaves generous room:
   * only tokens actually generated are billed, which makes a high ceiling
   * effectively free for the short results that are the common case.
   */
  VISION_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().default(16384),

  /** Limit for a single provider call or document download. */
  REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(60000),
  /**
   * Limit for a whole extraction: download, PDF rendering, and every page
   * with its retries. Keep it below the reverse proxy's read timeout (70s in
   * the README), so the client gets a clear error instead of a 504 while the
   * server keeps paying for provider calls nobody is waiting for.
   */
  EXTRACTION_TIMEOUT_MS: z.coerce.number().int().positive().default(65000),
  MAX_RETRIES: z.coerce.number().int().min(0).default(3),

  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
});

/**
 * Which credentials each provider needs. Only the ones of the DEFAULT
 * provider are mandatory (see the refinement below); the same map also
 * tells mcp/server.ts which providers are fully configured, and therefore
 * selectable from the tool input.
 */
export const REQUIRED_BY_PROVIDER = {
  anthropic: ['ANTHROPIC_API_KEY', 'VISION_MODEL'],
  ionos: ['IONOS_BASE_URL', 'IONOS_API_TOKEN', 'IONOS_OCR_MODEL'],
} as const;

// The default provider must be usable at startup, so its credentials are
// checked here rather than on the individual fields: startup fails fast and
// the message names the variable the operator has to set. A non-default
// provider with missing credentials is NOT a startup error - it simply
// stays unavailable, and a request naming it gets a clear error instead.
const envSchema = baseEnvSchema.superRefine((env, ctx) => {
  for (const field of REQUIRED_BY_PROVIDER[env.OCR_PROVIDER]) {
    if (env[field] === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [field],
        message: `${field} is required when OCR_PROVIDER=${env.OCR_PROVIDER}`,
      });
    }
  }
});

export type Env = z.infer<typeof envSchema>;

/** The providers whose credentials are all present in this configuration. */
export function configuredProviders(env: Env): readonly OcrProviderName[] {
  return OCR_PROVIDER_NAMES.filter((provider) =>
    REQUIRED_BY_PROVIDER[provider].every((field) => env[field] !== undefined),
  );
}

/**
 * Validates the process environment at startup (fail-fast): this is the
 * ONLY place in the codebase allowed to read `process.env` directly, per
 * CLAUDE.md. On invalid configuration, the process exits immediately with
 * a clear, non-sensitive error (the field names and validation issue, never
 * the offending values themselves).
 */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const fieldErrors = result.error.flatten().fieldErrors;
    console.error('Invalid environment configuration. Check the following variables:');
    for (const [field, issues] of Object.entries(fieldErrors)) {
      console.error(`  - ${field}: ${(issues ?? []).join('; ')}`);
    }
    process.exit(1);
  }
  return result.data;
}
