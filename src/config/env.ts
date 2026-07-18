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

const envSchema = z.object({
  ANTHROPIC_API_KEY: z.string().min(1, 'ANTHROPIC_API_KEY is required'),
  VISION_MODEL: z.string().min(1, 'VISION_MODEL is required'),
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
