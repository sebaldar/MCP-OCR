import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import forge from 'node-forge';
import { afterEach, describe, expect, it } from 'vitest';

import { COMPUTED_RIEPILOGHI_WARNING } from '../../src/document/text.parser';
import type {
  VisionExtractionRequest,
  VisionExtractionResult,
  VisionProvider,
} from '../../src/providers/vision.provider';
import type { InvoiceOutput } from '../../src/schemas/invoice.schema';
import { TEST_AUTH_TOKEN as AUTH_TOKEN, connectClient, startServer, type RunningServer } from './support/mcp-test-server';

const FIXTURES_DIR = join(__dirname, '../fixtures');
const SAMPLE_FATTURA_XML = readFileSync(join(FIXTURES_DIR, 'sample-fattura.xml'));

// Signs the fixture's bytes into a real CMS SignedData (.p7m) envelope,
// in-process with node-forge (already a project dependency) - same
// technique as tests/unit/document/p7m.unwrapper.test.ts, so this suite
// needs no external tool and no committed binary fixture.
function signAsP7m(content: Buffer): Buffer {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '01';
  cert.validity.notBefore = new Date();
  cert.validity.notAfter = new Date(Date.now() + 86400000);
  const attrs = [{ name: 'commonName', value: 'Test' }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(keys.privateKey, forge.md.sha256.create());

  const p7 = forge.pkcs7.createSignedData();
  p7.content = forge.util.createBuffer(content.toString('binary'), 'raw');
  p7.addCertificate(cert);
  p7.addSigner({
    key: keys.privateKey,
    certificate: cert,
    digestAlgorithm: forge.pki.oids.sha256!,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType!, value: forge.pki.oids.data! },
      { type: forge.pki.oids.messageDigest! },
    ],
  });
  p7.sign();
  const der = forge.asn1.toDer(p7.toAsn1()).getBytes();
  return Buffer.from(der, 'binary');
}

function imageInvoiceResult(overrides: Partial<InvoiceOutput> = {}): InvoiceOutput {
  return {
    tipo_documento: 'fattura',
    numero: 'IMG-1',
    data: '2026-07-01',
    valuta: 'EUR',
    cedente: {
      ragione_sociale: 'Acme S.r.l.',
      nome: null,
      cognome: null,
      partita_iva: '01234567897',
      codice_fiscale: null,
      indirizzo: { via: null, civico: null, cap: null, comune: null, provincia: null, nazione: null },
      contatti: { telefono: null, email: null, pec: null },
      rea: null,
      codice_sdi: null,
      tipo_soggetto: null,
    },
    cessionario: {
      ragione_sociale: null,
      nome: 'Mario',
      cognome: 'Rossi',
      partita_iva: null,
      codice_fiscale: null,
      indirizzo: { via: null, civico: null, cap: null, comune: null, provincia: null, nazione: null },
      contatti: { telefono: null, email: null, pec: null },
      rea: null,
      codice_sdi: null,
      tipo_soggetto: null,
    },
    righe: [],
    riepiloghi_iva: [],
    totale_imponibile: null,
    totale_imposta: null,
    totale_documento: null,
    confidence: 0.9,
    confidence_fields: {},
    warnings: [],
    ...overrides,
  };
}

// Counts calls instead of asserting `not.toHaveBeenCalled()` (there is no
// vi.fn() here): this is a hand-written VisionProvider stub, so a plain
// counter is the simplest way to prove the parser path never reaches it.
function countingVisionProvider(rawText: string): { provider: VisionProvider; calls: () => number } {
  let calls = 0;
  return {
    provider: {
      extract(_request: VisionExtractionRequest): Promise<VisionExtractionResult> {
        calls += 1;
        return Promise.resolve({ rawText });
      },
    },
    calls: () => calls,
  };
}

describe('extract_invoice HTTP + MCP integration', () => {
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

  it('lists extract_invoice as an available tool once authenticated', async () => {
    const { provider } = countingVisionProvider('{}');
    activeServer = await startServer(provider);
    activeClient = await connectClient(activeServer.baseUrl, AUTH_TOKEN);

    const { tools } = await activeClient.listTools();

    expect(tools.map((tool) => tool.name)).toContain('extract_invoice');
  });

  it('extracts a fattura from a real FatturaPA XML fixture without calling the vision provider', async () => {
    const { provider, calls } = countingVisionProvider('{}');
    activeServer = await startServer(provider);
    activeClient = await connectClient(activeServer.baseUrl, AUTH_TOKEN);

    const result = await activeClient.callTool({
      name: 'extract_invoice',
      arguments: {
        document: {
          type: 'base64',
          data: SAMPLE_FATTURA_XML.toString('base64'),
          mimeType: 'application/xml',
        },
      },
    });

    expect(result.isError).not.toBe(true);
    expect(calls()).toBe(0);
    expect(result.structuredContent).toMatchObject({
      tipo_documento: 'fattura',
      numero: '2026/45',
      cedente: { ragione_sociale: 'Acme Forniture Industriali S.r.l.', partita_iva: '01234567897' },
      cessionario: { nome: 'Mario', cognome: 'Rossi' },
    });
    const content = result.structuredContent as InvoiceOutput;
    expect(content.righe[0]).toMatchObject({ ean: '4006381333931', codice: 'ART-001' });
    expect(content.confidence).toBe(1);
  });

  it('extracts a fattura from a .p7m-signed version of the same XML fixture', async () => {
    const { provider, calls } = countingVisionProvider('{}');
    activeServer = await startServer(provider);
    activeClient = await connectClient(activeServer.baseUrl, AUTH_TOKEN);
    const p7m = signAsP7m(SAMPLE_FATTURA_XML);

    const result = await activeClient.callTool({
      name: 'extract_invoice',
      arguments: {
        document: { type: 'base64', data: p7m.toString('base64'), mimeType: 'application/pkcs7-mime' },
      },
    });

    expect(result.isError).not.toBe(true);
    expect(calls()).toBe(0);
    expect(result.structuredContent).toMatchObject({
      tipo_documento: 'fattura',
      numero: '2026/45',
    });
  });

  it('extracts an invoice from an image via the vision pipeline, like extract_demographics', async () => {
    const expected = imageInvoiceResult();
    const { provider, calls } = countingVisionProvider(JSON.stringify(expected));
    activeServer = await startServer(provider);
    activeClient = await connectClient(activeServer.baseUrl, AUTH_TOKEN);

    const documentBytes = readFileSync(join(FIXTURES_DIR, 'sample.png'));
    const result = await activeClient.callTool({
      name: 'extract_invoice',
      arguments: {
        document: { type: 'base64', data: documentBytes.toString('base64'), mimeType: 'image/png' },
      },
    });

    expect(result.isError).not.toBe(true);
    expect(calls()).toBe(1);
    expect(result.structuredContent).toMatchObject({ numero: 'IMG-1', cessionario: { nome: 'Mario' } });
  });

  describe('multi-page invoice through a transcription-only provider', () => {
    const lines = (description: string, amount: string): string =>
      '<table><tr><th>Descrizione</th><th>Importo</th><th>IVA</th></tr>' +
      `<tr><td>${description}</td><td>${amount}</td><td>22</td></tr></table>`;
    const PRINTED_SUMMARY =
      '<table><tr><th>Aliquota</th><th>Imponibile</th><th>Imposta</th></tr>' +
      '<tr><td>22</td><td>30,00</td><td>6,60</td></tr></table>';

    async function extractPages(transcriptions: readonly string[]): Promise<InvoiceOutput> {
      let call = 0;
      activeServer = await startServer({
        outputFormat: 'text',
        extract: () => Promise.resolve({ rawText: transcriptions[call++]! }),
      });
      activeClient = await connectClient(activeServer.baseUrl, AUTH_TOKEN);
      const data = readFileSync(join(FIXTURES_DIR, 'sample.png')).toString('base64');
      const result = await activeClient.callTool({
        name: 'extract_invoice',
        arguments: {
          document: transcriptions.map(() => ({ type: 'base64', data, mimeType: 'image/png' })),
        },
      });
      expect(result.isError).not.toBe(true);
      return result.structuredContent as InvoiceOutput;
    }

    it.each([
      ['last', [lines('Vite', '10,00'), lines('Dado', '20,00') + PRINTED_SUMMARY]],
      ['first', [lines('Vite', '10,00') + PRINTED_SUMMARY, lines('Dado', '20,00')]],
    ])('keeps every line and only the summary printed on the %s page', async (_label, pages) => {
      const content = await extractPages(pages);

      expect(content.righe.map((riga) => riga.descrizione)).toEqual(['Vite', 'Dado']);
      expect(content.riepiloghi_iva).toEqual([
        { aliquota_iva: 22, natura_iva: null, imponibile: 30, imposta: 6.6 },
      ]);
      expect(content.confidence_fields).toHaveProperty(['riepiloghi_iva.0.imponibile']);
      expect(content.confidence_fields).not.toHaveProperty(['riepiloghi_iva.1.imponibile']);
      expect(content.warnings).not.toContain(COMPUTED_RIEPILOGHI_WARNING);
    });

    it('keeps the computed summaries, with a warning, when no page prints one', async () => {
      const content = await extractPages([lines('Vite', '10,00'), lines('Dado', '20,00')]);

      expect(content.riepiloghi_iva.map((riepilogo) => riepilogo.imponibile)).toEqual([10, 20]);
      expect(content.warnings).toContain(COMPUTED_RIEPILOGHI_WARNING);
    });
  });

  it('rejects XML input to extract_demographics, which never opted into structured-document parsing', async () => {
    const { provider } = countingVisionProvider('{}');
    activeServer = await startServer(provider);
    activeClient = await connectClient(activeServer.baseUrl, AUTH_TOKEN);

    const result = await activeClient.callTool({
      name: 'extract_demographics',
      arguments: {
        document: {
          type: 'base64',
          data: SAMPLE_FATTURA_XML.toString('base64'),
          mimeType: 'application/xml',
        },
      },
    });

    expect(result.isError).toBe(true);
    const [content] = result.content as Array<{ type: string; text: string }>;
    const parsedError: unknown = JSON.parse(content!.text);
    expect(parsedError).toMatchObject({ code: 'unsupported_mime_type_for_tool' });
  });

  // Regression test: XmlParseError/P7mUnwrapError were originally missing
  // from base.tool.ts's error-to-stable-code mapping, so both collapsed
  // into a generic "internal_error" instead of their own stable code.
  it('surfaces XmlParseError as its own stable code, not a generic internal_error', async () => {
    const { provider } = countingVisionProvider('{}');
    activeServer = await startServer(provider);
    activeClient = await connectClient(activeServer.baseUrl, AUTH_TOKEN);

    const malformedXml = Buffer.from('<?xml version="1.0"?><FatturaElettronica><Unclosed>', 'utf-8');
    const result = await activeClient.callTool({
      name: 'extract_invoice',
      arguments: {
        document: { type: 'base64', data: malformedXml.toString('base64'), mimeType: 'application/xml' },
      },
    });

    expect(result.isError).toBe(true);
    const [content] = result.content as Array<{ type: string; text: string }>;
    const parsedError: unknown = JSON.parse(content!.text);
    expect(parsedError).toMatchObject({ code: 'malformed_xml' });
  });
});
