import type { Server } from 'node:http';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import type { Env } from '../../../src/config/env';
import { buildApp } from '../../../src/mcp/server';
import type { VisionProvider } from '../../../src/providers/vision.provider';

// Shared by every integration suite that needs a real, running instance of
// the server (auth, transport, document loading, extraction pipeline) but
// without a real AI provider call - per docs/SPEC.md, that is reserved for
// the opt-in RUN_LIVE_TESTS suite.
export const TEST_AUTH_TOKEN = 'integration-test-token';

export function testEnv(overrides: Partial<Env> = {}): Env {
  return {
    OCR_PROVIDER: 'anthropic',
    ANTHROPIC_API_KEY: 'unused-because-the-vision-provider-is-overridden',
    VISION_MODEL: 'unused-because-the-vision-provider-is-overridden',
    MCP_AUTH_TOKEN: TEST_AUTH_TOKEN,
    HTTP_PORT: 0,
    TRUST_PROXY: false,
    RATE_LIMIT_WINDOW_MS: 60000,
    RATE_LIMIT_MAX_REQUESTS: 1000,
    MAX_FILE_SIZE_MB: 10,
    MAX_PDF_PAGES: 10,
    PDF_RENDER_DPI: 150,
    MAX_DOCUMENT_PARTS: 4,
    REQUEST_TIMEOUT_MS: 5000,
    MAX_RETRIES: 0,
    LOG_LEVEL: 'error',
    ...overrides,
  };
}

export interface RunningServer {
  readonly baseUrl: string;
  close(): Promise<void>;
}

export async function startServer(
  visionProvider: VisionProvider,
  envOverrides: Partial<Env> = {},
): Promise<RunningServer> {
  const app = buildApp(testEnv(envOverrides), { visionProvider });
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
