import type { Server } from 'node:http';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import type { Env } from '../../../src/config/env';
import { buildApp } from '../../../src/mcp/server';
import type { VisionProvider } from '../../../src/providers/vision.provider';
import { OCR_PROVIDER_NAMES, type OcrProviderName } from '../../../src/schemas/base.schema';

// Shared by every integration suite that needs a real, running instance of
// the server (auth, transport, document loading, extraction pipeline) but
// without a real AI provider call - per docs/SPEC.md, that is reserved for
// the opt-in RUN_LIVE_TESTS suite.
export const TEST_AUTH_TOKEN = 'integration-test-token';

export function testEnv(overrides: Partial<Env> = {}): Env {
  return {
    OCR_PROVIDER: 'ionos',
    ANTHROPIC_API_KEY: 'unused-because-the-vision-providers-are-overridden',
    VISION_MODEL: 'unused-because-the-vision-providers-are-overridden',
    IONOS_BASE_URL: 'https://ionos.invalid/v1',
    IONOS_API_TOKEN: 'unused-because-the-vision-providers-are-overridden',
    IONOS_OCR_MODEL: 'unused-because-the-vision-providers-are-overridden',
    MCP_AUTH_TOKEN: TEST_AUTH_TOKEN,
    HTTP_PORT: 0,
    TRUST_PROXY: false,
    RATE_LIMIT_WINDOW_MS: 60000,
    RATE_LIMIT_MAX_REQUESTS: 1000,
    MAX_FILE_SIZE_MB: 10,
    MAX_PDF_PAGES: 10,
    PDF_RENDER_DPI: 150,
    MAX_DOCUMENT_PARTS: 4,
    VISION_MAX_OUTPUT_TOKENS: 16384,
    REQUEST_TIMEOUT_MS: 5000,
    EXTRACTION_TIMEOUT_MS: 10000,
    MAX_RETRIES: 0,
    LOG_LEVEL: 'error',
    ...overrides,
  };
}

export interface RunningServer {
  readonly baseUrl: string;
  close(): Promise<void>;
}

/**
 * The same stub answers for every provider, so a suite that is not about
 * provider selection behaves identically whichever one the request names
 * (or omits). Suites that DO care - e.g. a provider missing from the
 * deployment - use startServerWithProviders below.
 */
export async function startServer(
  visionProvider: VisionProvider,
  envOverrides: Partial<Env> = {},
): Promise<RunningServer> {
  return startServerWithProviders(
    new Map(OCR_PROVIDER_NAMES.map((provider) => [provider, visionProvider])),
    envOverrides,
  );
}

export async function startServerWithProviders(
  visionProviders: ReadonlyMap<OcrProviderName, VisionProvider>,
  envOverrides: Partial<Env> = {},
): Promise<RunningServer> {
  const app = buildApp(testEnv(envOverrides), { visionProviders });
  const httpServer: Server = http.createServer(app);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const address = httpServer.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${String(address.port)}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        httpServer.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

export async function connectClient(baseUrl: string, token: string | undefined): Promise<Client> {
  const client = new Client({ name: 'integration-test-client', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: token ? { headers: { Authorization: `Bearer ${token}` } } : {},
  });
  await client.connect(transport);
  return client;
}
