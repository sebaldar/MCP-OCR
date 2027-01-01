import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Env } from '../../src/config/env';
import { buildApp } from '../../src/mcp/server';
import { AnthropicVisionProvider } from '../../src/providers/anthropic.provider';

// Opt-in only, per docs/SPEC.md ("i test che richiedono il provider AI reale
// devono essere separati e attivabili solo con variabile d'ambiente
// dedicata"): this suite makes real, billed calls to the Anthropic API and
// is never part of `npm run test`. Run with:
//   RUN_LIVE_TESTS=1 ANTHROPIC_API_KEY=... VISION_MODEL=... npx vitest run tests/integration/live-anthropic.integration.test.ts
const LIVE = process.env.RUN_LIVE_TESTS === '1';

describe.skipIf(!LIVE)('extract_demographics against the real Anthropic API', () => {
  const AUTH_TOKEN = 'live-integration-test-token';
  let httpServer: Server;
  let baseUrl: string;
  let client: Client;

  beforeAll(async () => {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    const model = process.env.VISION_MODEL;
    if (!apiKey || !model) {
      throw new Error('RUN_LIVE_TESTS=1 requires ANTHROPIC_API_KEY and VISION_MODEL to be set');
    }

    const visionProvider = new AnthropicVisionProvider(new Anthropic({ apiKey }), model, 60000, 16384);

    const env: Env = {
      OCR_PROVIDER: 'anthropic',
      ANTHROPIC_API_KEY: apiKey,
      VISION_MODEL: model,
      MCP_AUTH_TOKEN: AUTH_TOKEN,
      HTTP_PORT: 0,
      TRUST_PROXY: false,
      RATE_LIMIT_WINDOW_MS: 60000,
      RATE_LIMIT_MAX_REQUESTS: 1000,
      MAX_FILE_SIZE_MB: 10,
      MAX_PDF_PAGES: 10,
      PDF_RENDER_DPI: 150,
      MAX_DOCUMENT_PARTS: 4,
      VISION_MAX_OUTPUT_TOKENS: 16384,
      REQUEST_TIMEOUT_MS: 60000,
      EXTRACTION_TIMEOUT_MS: 65000,
      MAX_RETRIES: 3,
      LOG_LEVEL: 'info',
    };

    const app = buildApp(env, { visionProviders: new Map([['anthropic', visionProvider]]) });
    httpServer = http.createServer(app);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const address = httpServer.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${String(address.port)}`;

    client = new Client({ name: 'live-integration-test-client', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${AUTH_TOKEN}` } },
    });
    await client.connect(transport);
  });

  afterAll(async () => {
    await client.close();
    await new Promise<void>((resolve, reject) => {
      httpServer.close((error) => (error ? reject(error) : resolve()));
    });
  });

  it('returns a schema-valid structured result for a real fixture image', async () => {
    const documentBytes = readFileSync(join(__dirname, '../fixtures/sample.png'));

    const result = await client.callTool({
      name: 'extract_demographics',
      arguments: {
        document: { type: 'base64', data: documentBytes.toString('base64'), mimeType: 'image/png' },
      },
    });

    expect(result.isError).not.toBe(true);
    // The fixture is a synthetic 1x1 pixel, not a real document, so we only
    // assert the shape the real model+schema pipeline produces, never
    // specific extracted values.
    expect(typeof result.structuredContent).toBe('object');
    const structuredContent = result.structuredContent as Record<string, unknown>;
    expect(typeof structuredContent.confidence).toBe('number');
    expect(typeof structuredContent.confidence_fields).toBe('object');
    expect(Array.isArray(structuredContent.warnings)).toBe(true);
  }, 30000);
});
