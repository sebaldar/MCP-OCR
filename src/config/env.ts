import 'dotenv/config';
import { z } from 'zod';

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
   * Which vision/OCR backend serves image and PDF documents. `anthropic` is
   * a frontier vision model returning JSON directly; `ionos` is an
   * EU-hosted transcription-only OCR (LightOnOCR) whose markdown output is
   * parsed server-side - far cheaper, lower recall, unrecognized fields
   * left empty. XML/.p7m documents never reach either one.
   */
  OCR_PROVIDER: z.enum(['anthropic', 'ionos']).default('anthropic'),

  // Required only when OCR_PROVIDER=anthropic (see the refinement below):
  // an IONOS-only deployment must not be forced to hold an Anthropic key.
  ANTHROPIC_API_KEY: optionalCredential(),
  VISION_MODEL: optionalCredential(),

  // Required only when OCR_PROVIDER=ionos.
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

  REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(60000),
  MAX_RETRIES: z.coerce.number().int().min(0).default(3),

  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
});

// Which credentials are mandatory depends on the selected provider, so the
// check belongs here rather than on the individual fields. Startup still
// fails fast, and the message names the variable the operator has to set.
const REQUIRED_BY_PROVIDER = {
  anthropic: ['ANTHROPIC_API_KEY', 'VISION_MODEL'],
  ionos: ['IONOS_BASE_URL', 'IONOS_API_TOKEN', 'IONOS_OCR_MODEL'],
} as const;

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
