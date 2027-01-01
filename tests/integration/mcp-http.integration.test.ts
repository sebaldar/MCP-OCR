import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';

import type {
  VisionExtractionRequest,
  VisionExtractionResult,
  VisionProvider,
} from '../../src/providers/vision.provider';
import type { OcrProviderName } from '../../src/schemas/base.schema';
import type { DemographicsOutput } from '../../src/schemas/demographics.schema';
import {
  TEST_AUTH_TOKEN as AUTH_TOKEN,
  connectClient,
  startServer,
  startServerWithProviders,
  type RunningServer,
} from './support/mcp-test-server';

const FIXTURES_DIR = join(__dirname, '../fixtures');

function isPopplerAvailable(): boolean {
  try {
    execFileSync('pdfinfo', ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function demographicsResult(overrides: Partial<DemographicsOutput> = {}): DemographicsOutput {
  return {
    ragione_sociale: 'Acme S.r.l.',
    nome: null,
    cognome: null,
    partita_iva: '12345678903',
    codice_fiscale: '12345678903',
    indirizzo: {
      via: 'Via Roma',
      civico: '1',
      cap: '00100',
      comune: 'Roma',
      provincia: 'RM',
      nazione: 'Italia',
    },
    contatti: { telefono: null, email: null, pec: null },
    rea: null,
    codice_sdi: null,
    tipo_soggetto: 'persona_giuridica',
    confidence: 0.95,
    confidence_fields: { ragione_sociale: 0.95 },
    warnings: [],
    ...overrides,
  };
}

// A fully mocked VisionProvider: this suite exercises the real HTTP/MCP
// transport, auth, document loading and extraction pipeline end to end, but
// never calls a real AI provider - per docs/SPEC.md, that is reserved for
// the opt-in RUN_LIVE_TESTS suite.
function stubVisionProvider(rawText: string | (() => string)): VisionProvider {
  return {
    extract(_request: VisionExtractionRequest): Promise<VisionExtractionResult> {
      return Promise.resolve({ rawText: typeof rawText === 'function' ? rawText() : rawText });
    },
  };
}

describe('mcp-ocr-anagrafica HTTP + MCP integration', () => {
  let activeServer: RunningServer | undefined;
  let activeClient: Awaited<ReturnType<typeof connectClient>> | undefined;

  afterEach(async () => {
    if (activeClient) {
      await activeClient.close();
      activeClient = undefined;
    }
    if (activeServer) {
      await activeServer.close();
      activeServer = undefined;
    }
  });

  it('responds to the unauthenticated health check', async () => {
    activeServer = await startServer(stubVisionProvider('{}'));

    const response = await fetch(`${activeServer.baseUrl}/health`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
  });

  it('rejects a /mcp request with no Authorization header with a bare 401', async () => {
    activeServer = await startServer(stubVisionProvider('{}'));

    const response = await fetch(`${activeServer.baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });

    expect(response.status).toBe(401);
    const body: unknown = await response.json();
    expect(body).toEqual({ error: 'unauthorized' });
  });

  it('rejects a /mcp request with an incorrect bearer token with a bare 401', async () => {
    activeServer = await startServer(stubVisionProvider('{}'));

    const response = await fetch(`${activeServer.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: 'Bearer the-wrong-token',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });

    expect(response.status).toBe(401);
  });

  describe('request body handling order', () => {
    // Both bodies are rejected by the body parser itself (400 / 413), so a
    // 401 or 429 proves the request was refused before its body was read.
    const MALFORMED_BODY = '{not json';
    const OVERSIZED_BODY = JSON.stringify({ padding: 'x'.repeat(2 * 1024 * 1024) });
    const SMALL_LIMIT = { MAX_FILE_SIZE_MB: 1, MAX_DOCUMENT_PARTS: 1 };

    function post(baseUrl: string, body: string, token?: string): Promise<Response> {
      return fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        },
        body,
      });
    }

    const unusedProvider: VisionProvider = {
      extract: () => Promise.reject(new Error('the provider must not be called')),
    };

    it.each([
      ['malformed', MALFORMED_BODY, 400],
      ['oversized', OVERSIZED_BODY, 413],
    ])(
      'reports a %s body only to an authenticated caller, and answers 401 otherwise',
      async (_label, body, authenticatedStatus) => {
        activeServer = await startServer(unusedProvider, SMALL_LIMIT);

        expect((await post(activeServer.baseUrl, body)).status).toBe(401);
        expect((await post(activeServer.baseUrl, body, 'wrong-token')).status).toBe(401);
        expect((await post(activeServer.baseUrl, body, AUTH_TOKEN)).status).toBe(
          authenticatedStatus,
        );
      },
    );

    it('counts unauthenticated requests with an unreadable body against the IP rate limit', async () => {
      activeServer = await startServer(unusedProvider, { RATE_LIMIT_MAX_REQUESTS: 2 });

      const statuses: number[] = [];
      for (let i = 0; i < 3; i += 1) {
        statuses.push((await post(activeServer.baseUrl, MALFORMED_BODY)).status);
      }
      expect(statuses).toEqual([401, 401, 429]);
    });
  });

  it('returns a stable extraction_timeout error when processing takes too long', async () => {
    activeServer = await startServer(
      { extract: () => new Promise(() => undefined) },
      { EXTRACTION_TIMEOUT_MS: 100 },
    );
    activeClient = await connectClient(activeServer.baseUrl, AUTH_TOKEN);

    const result = (await activeClient.callTool({
      name: 'extract_demographics',
      arguments: {
        document: {
          type: 'base64',
          data: readFileSync(join(FIXTURES_DIR, 'sample.png')).toString('base64'),
          mimeType: 'image/png',
        },
      },
    })) as CallToolResult;

    expect(result.isError).toBe(true);
    const [content] = result.content;
    expect(content?.type === 'text' ? content.text : '').toContain('"code":"extraction_timeout"');
  });

  it('lists extract_demographics as an available tool once authenticated', async () => {
    activeServer = await startServer(stubVisionProvider('{}'));
    activeClient = await connectClient(activeServer.baseUrl, AUTH_TOKEN);

    const { tools } = await activeClient.listTools();

    expect(tools.map((tool) => tool.name)).toContain('extract_demographics');
  });

  it('extracts structured data from a real fixture image via the full MCP pipeline', async () => {
    const expected = demographicsResult();
    activeServer = await startServer(stubVisionProvider(JSON.stringify(expected)));
    activeClient = await connectClient(activeServer.baseUrl, AUTH_TOKEN);

    const documentBytes = readFileSync(join(FIXTURES_DIR, 'sample.png'));
    const result = await activeClient.callTool({
      name: 'extract_demographics',
      arguments: {
        document: { type: 'base64', data: documentBytes.toString('base64'), mimeType: 'image/png' },
      },
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      ragione_sociale: 'Acme S.r.l.',
      partita_iva: '12345678903',
      tipo_soggetto: 'persona_giuridica',
    });
  });

  it('returns a structured, stable-coded tool error when the fixture content does not match its declared MIME type', async () => {
    activeServer = await startServer(stubVisionProvider('{}'));
    activeClient = await connectClient(activeServer.baseUrl, AUTH_TOKEN);

    const documentBytes = readFileSync(join(FIXTURES_DIR, 'not-an-image.txt'));
    const result = await activeClient.callTool({
      name: 'extract_demographics',
      arguments: {
        document: { type: 'base64', data: documentBytes.toString('base64'), mimeType: 'image/png' },
      },
    });

    expect(result.isError).toBe(true);
    const [content] = result.content as Array<{ type: string; text: string }>;
    const parsedError: unknown = JSON.parse(content!.text);
    expect(parsedError).toMatchObject({ code: 'unsupported_mime_type' });
  });

  it.runIf(isPopplerAvailable())(
    'renders and extracts data from a real multi-page-capable PDF fixture',
    async () => {
      const expected = demographicsResult({ ragione_sociale: 'PDF Fixture Srl' });
      activeServer = await startServer(stubVisionProvider(JSON.stringify(expected)));
      activeClient = await connectClient(activeServer.baseUrl, AUTH_TOKEN);

      const documentBytes = readFileSync(join(FIXTURES_DIR, 'sample.pdf'));
      const result = await activeClient.callTool({
        name: 'extract_demographics',
        arguments: {
          document: {
            type: 'base64',
            data: documentBytes.toString('base64'),
            mimeType: 'application/pdf',
          },
        },
      });

      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({ ragione_sociale: 'PDF Fixture Srl' });
    },
  );

  it('merges fronte/retro (two image parts) of the same document into a single result', async () => {
    // Front and back each carry a different, non-overlapping field: a
    // genuine multi-part submission (e.g. an ID card or business card),
    // not two identical copies of the same page.
    const front = demographicsResult({
      ragione_sociale: 'Acme S.r.l.',
      partita_iva: null,
      codice_fiscale: null,
      confidence: 0.9,
      confidence_fields: { ragione_sociale: 0.9 },
    });
    const back = demographicsResult({
      ragione_sociale: null,
      partita_iva: '12345678903',
      codice_fiscale: '12345678903',
      confidence: 0.85,
      confidence_fields: { partita_iva: 0.85, codice_fiscale: 0.85 },
    });
    let call = 0;
    const responses = [JSON.stringify(front), JSON.stringify(back)];
    activeServer = await startServer(stubVisionProvider(() => responses[call++]!));
    activeClient = await connectClient(activeServer.baseUrl, AUTH_TOKEN);

    const documentBytes = readFileSync(join(FIXTURES_DIR, 'sample.png'));
    const part = { type: 'base64' as const, data: documentBytes.toString('base64'), mimeType: 'image/png' as const };
    const result = await activeClient.callTool({
      name: 'extract_demographics',
      arguments: { document: [part, part] },
    });

    expect(result.isError).not.toBe(true);
    expect(call).toBe(2);
    expect(result.structuredContent).toMatchObject({
      ragione_sociale: 'Acme S.r.l.',
      partita_iva: '12345678903',
      codice_fiscale: '12345678903',
    });
  });

  it('rejects a multi-part submission exceeding MAX_DOCUMENT_PARTS with a stable-coded error', async () => {
    activeServer = await startServer(stubVisionProvider('{}'), { MAX_DOCUMENT_PARTS: 1 });
    activeClient = await connectClient(activeServer.baseUrl, AUTH_TOKEN);

    const documentBytes = readFileSync(join(FIXTURES_DIR, 'sample.png'));
    const part = { type: 'base64' as const, data: documentBytes.toString('base64'), mimeType: 'image/png' as const };
    const result = await activeClient.callTool({
      name: 'extract_demographics',
      arguments: { document: [part, part] },
    });

    expect(result.isError).toBe(true);
    const [content] = result.content as Array<{ type: string; text: string }>;
    const parsedError: unknown = JSON.parse(content!.text);
    expect(parsedError).toMatchObject({ code: 'too_many_document_parts' });
  });

  describe('provider selection from the tool input', () => {
    // The default in testEnv is `ionos`, so each stub reports which backend
    // actually served the call and the assertions never depend on a
    // provider's real behavior.
    function providerStubs(
      available: readonly OcrProviderName[] = ['anthropic', 'ionos'],
    ): ReadonlyMap<OcrProviderName, VisionProvider> {
      return new Map(
        available.map((provider) => [
          provider,
          stubVisionProvider(
            JSON.stringify(demographicsResult({ ragione_sociale: `served-by-${provider}` })),
          ),
        ]),
      );
    }

    async function extract(provider?: OcrProviderName): Promise<CallToolResult> {
      activeClient = await connectClient(activeServer!.baseUrl, AUTH_TOKEN);
      const documentBytes = readFileSync(join(FIXTURES_DIR, 'sample.png'));
      return (await activeClient.callTool({
        name: 'extract_demographics',
        arguments: {
          document: {
            type: 'base64',
            data: documentBytes.toString('base64'),
            mimeType: 'image/png',
          },
          ...(provider ? { provider } : {}),
        },
      })) as CallToolResult;
    }

    it('declares provider as an optional tool input alongside document', async () => {
      activeServer = await startServerWithProviders(providerStubs());
      activeClient = await connectClient(activeServer.baseUrl, AUTH_TOKEN);

      const { tools } = await activeClient.listTools();

      const inputSchema = tools.find((tool) => tool.name === 'extract_demographics')?.inputSchema;
      expect(inputSchema?.properties).toHaveProperty('provider');
      expect(inputSchema?.required).toEqual(['document']);
    });

    it('falls back to the deployment default when the input names no provider', async () => {
      activeServer = await startServerWithProviders(providerStubs());

      const result = await extract();

      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({ ragione_sociale: 'served-by-ionos' });
    });

    it('routes the call to the provider named in the input', async () => {
      activeServer = await startServerWithProviders(providerStubs());

      const result = await extract('anthropic');

      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({ ragione_sociale: 'served-by-anthropic' });
    });

    it('returns a stable-coded error when the named provider is not configured', async () => {
      activeServer = await startServerWithProviders(providerStubs(['ionos']));

      const result = await extract('anthropic');

      expect(result.isError).toBe(true);
      const [content] = result.content as Array<{ type: string; text: string }>;
      const parsedError: unknown = JSON.parse(content!.text);
      expect(parsedError).toMatchObject({ code: 'provider_not_configured' });
    });

    it('rejects an unknown provider name at the schema boundary', async () => {
      activeServer = await startServerWithProviders(providerStubs());
      activeClient = await connectClient(activeServer.baseUrl, AUTH_TOKEN);

      const documentBytes = readFileSync(join(FIXTURES_DIR, 'sample.png'));
      const result = await activeClient.callTool({
        name: 'extract_demographics',
        arguments: {
          document: {
            type: 'base64',
            data: documentBytes.toString('base64'),
            mimeType: 'image/png',
          },
          provider: 'some-other-vendor',
        },
      });

      // Rejected by the SDK's own input validation, before any provider is
      // resolved: the document never leaves the process.
      expect(result.isError).toBe(true);
      const [content] = result.content as Array<{ type: string; text: string }>;
      expect(content!.text).toContain('provider');
    });
  });
});
