import { describe, expect, it } from 'vitest';

import { configuredProviders, type Env } from '../../../src/config/env';

// A configuration where BOTH providers are fully credentialed, so each test
// can remove exactly what it wants to be missing. The values are irrelevant
// here: configuredProviders only asks whether a credential is present.
function env(overrides: Partial<Env> = {}): Env {
  return {
    OCR_PROVIDER: 'ionos',
    ANTHROPIC_API_KEY: 'anthropic-key',
    VISION_MODEL: 'anthropic-model',
    IONOS_BASE_URL: 'https://ionos.invalid/v1',
    IONOS_API_TOKEN: 'ionos-token',
    IONOS_OCR_MODEL: 'ionos-model',
    MCP_AUTH_TOKEN: 'auth-token',
    HTTP_PORT: 3000,
    TRUST_PROXY: false,
    RATE_LIMIT_WINDOW_MS: 60000,
    RATE_LIMIT_MAX_REQUESTS: 30,
    MAX_FILE_SIZE_MB: 10,
    MAX_PDF_PAGES: 10,
    PDF_RENDER_DPI: 150,
    MAX_DOCUMENT_PARTS: 4,
    VISION_MAX_OUTPUT_TOKENS: 16384,
    REQUEST_TIMEOUT_MS: 60000,
    EXTRACTION_TIMEOUT_MS: 65000,
    MAX_RETRIES: 3,
    LOG_LEVEL: 'error',
    ...overrides,
  };
}

describe('configuredProviders', () => {
  it('reports both providers when every credential is present', () => {
    expect(configuredProviders(env())).toEqual(['anthropic', 'ionos']);
  });

  it('omits a provider whose credentials are absent', () => {
    expect(configuredProviders(env({ ANTHROPIC_API_KEY: undefined }))).toEqual(['ionos']);
    expect(configuredProviders(env({ IONOS_API_TOKEN: undefined }))).toEqual(['anthropic']);
  });

  it('omits a provider that is only partially configured', () => {
    // Half-filled credentials are the realistic operator mistake: the
    // provider must not become selectable, or the failure would surface as
    // a provider call with an empty model/token instead of a clear error.
    expect(configuredProviders(env({ VISION_MODEL: undefined }))).toEqual(['ionos']);
  });
});
