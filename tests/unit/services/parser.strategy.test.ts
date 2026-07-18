import forge from 'node-forge';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';

import type { LoadedDocument } from '../../../src/document/loader';
import { confidenceFieldsSchema, confidenceSchema, warningsSchema } from '../../../src/schemas/base.schema';
import { ExtractionError } from '../../../src/services/extraction-strategy';
import type { ExtractionStrategyContext } from '../../../src/services/extraction-strategy';
import { ParserExtractionStrategy } from '../../../src/services/parser.strategy';

const testOutputSchema = z.object({
  value: z.string().nullable(),
  confidence: confidenceSchema,
  confidence_fields: confidenceFieldsSchema,
  warnings: warningsSchema,
});
type TestOutput = z.infer<typeof testOutputSchema>;

function pageOutput(overrides: Partial<TestOutput> = {}): TestOutput {
  return { value: null, confidence: 1, confidence_fields: {}, warnings: [], ...overrides };
}

function context(
  overrides: Partial<ExtractionStrategyContext<TestOutput>> = {},
): ExtractionStrategyContext<TestOutput> {
  return {
    systemPrompt: 'unused by this strategy',
    schema: testOutputSchema,
    onRetry: () => {
      // unused by this strategy: parsing is deterministic, never retried
    },
    ...overrides,
  };
}

// Signs arbitrary text into a real CMS SignedData (.p7m) envelope,
// in-process with node-forge, mirroring the approach in
// p7m.unwrapper.test.ts (no external tool, no fixture files).
let keys: forge.pki.rsa.KeyPair | undefined;
let cert: forge.pki.Certificate | undefined;

function signPkcs7(content: string): Buffer {
  if (!keys || !cert) {
    keys = forge.pki.rsa.generateKeyPair(2048);
    cert = forge.pki.createCertificate();
    cert.publicKey = keys.publicKey;
    cert.serialNumber = '01';
    cert.validity.notBefore = new Date();
    cert.validity.notAfter = new Date(Date.now() + 86400000);
    const attrs = [{ name: 'commonName', value: 'Test' }];
    cert.setSubject(attrs);
    cert.setIssuer(attrs);
    cert.sign(keys.privateKey, forge.md.sha256.create());
  }

  const p7 = forge.pkcs7.createSignedData();
  p7.content = forge.util.createBuffer(content, 'utf8');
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

// A stub deterministic mapper standing in for extract_invoice's real
// parseInvoiceXml: this strategy is schema/format-agnostic by design (see
// parser.strategy.ts), so exercising it with a trivial mapper is enough to
// prove the routing/unwrapping/validation plumbing around it works.
function extractValueFromXml(bytes: Buffer): unknown {
  const match = /<value>(.*?)<\/value>/.exec(bytes.toString('utf-8'));
  return { value: match?.[1] ?? null, confidence: 1, confidence_fields: {}, warnings: [] };
}

describe('ParserExtractionStrategy', () => {
  it('rejects with unsupported_mime_type_for_tool when no parseStructuredDocument mapper is supplied', async () => {
    const strategy = new ParserExtractionStrategy();
    const loaded: LoadedDocument = { data: Buffer.from('<?xml?><value>x</value>'), mimeType: 'application/xml' };

    await expect(strategy.extractPages([loaded], context())).rejects.toMatchObject({
      code: 'unsupported_mime_type_for_tool',
    });
  });

  it('maps and validates a plain XML document via the supplied mapper', async () => {
    const strategy = new ParserExtractionStrategy();
    const loaded: LoadedDocument = {
      data: Buffer.from('<?xml version="1.0"?><value>hello</value>'),
      mimeType: 'application/xml',
    };

    const pages = await strategy.extractPages(
      [loaded],
      context({ parseStructuredDocument: extractValueFromXml }),
    );

    expect(pages).toEqual([pageOutput({ value: 'hello' })]);
  });

  it('unwraps a .p7m envelope before applying the mapper', async () => {
    const strategy = new ParserExtractionStrategy();
    const signed = signPkcs7('<?xml version="1.0"?><value>from-p7m</value>');
    const loaded: LoadedDocument = { data: signed, mimeType: 'application/pkcs7-mime' };

    const pages = await strategy.extractPages(
      [loaded],
      context({ parseStructuredDocument: extractValueFromXml }),
    );

    expect(pages).toEqual([pageOutput({ value: 'from-p7m' })]);
  });

  it('rejects a .p7m envelope whose embedded content is not XML', async () => {
    const strategy = new ParserExtractionStrategy();
    const signed = signPkcs7('this is not xml at all');
    const loaded: LoadedDocument = { data: signed, mimeType: 'application/pkcs7-mime' };

    await expect(
      strategy.extractPages([loaded], context({ parseStructuredDocument: extractValueFromXml })),
    ).rejects.toMatchObject({ code: 'unsupported_mime_type_for_tool' });
  });

  it('rejects with schema_validation_failed when the mapped object does not match the schema', async () => {
    const strategy = new ParserExtractionStrategy();
    const loaded: LoadedDocument = { data: Buffer.from('<?xml?>'), mimeType: 'application/xml' };

    await expect(
      strategy.extractPages([loaded], context({ parseStructuredDocument: () => ({ unrelated: true }) })),
    ).rejects.toMatchObject({ code: 'schema_validation_failed' });
  });

  it('rejects synchronously-thrown mapper errors as a promise rejection, not a synchronous throw', async () => {
    const strategy = new ParserExtractionStrategy();
    const loaded: LoadedDocument = { data: Buffer.from('<?xml?>'), mimeType: 'application/xml' };

    let pending: Promise<unknown> | undefined;
    expect(() => {
      pending = strategy.extractPages(
        [loaded],
        context({
          parseStructuredDocument: () => {
            throw new Error('mapper blew up');
          },
        }),
      );
    }).not.toThrow();

    await expect(pending).rejects.toThrow('mapper blew up');
  });

  it('rejects when given more than one part (structured documents are never multi-part)', async () => {
    const strategy = new ParserExtractionStrategy();
    const partA: LoadedDocument = { data: Buffer.from('<?xml?><value>a</value>'), mimeType: 'application/xml' };
    const partB: LoadedDocument = { data: Buffer.from('<?xml?><value>b</value>'), mimeType: 'application/xml' };

    await expect(
      strategy.extractPages([partA, partB], context({ parseStructuredDocument: extractValueFromXml })),
    ).rejects.toMatchObject({ code: 'mixed_or_unsupported_document_parts' });
  });

  it('propagates ExtractionError as-is (not wrapped)', async () => {
    const strategy = new ParserExtractionStrategy();
    const loaded: LoadedDocument = { data: Buffer.from('<?xml?>'), mimeType: 'application/xml' };

    try {
      await strategy.extractPages([loaded], context());
    } catch (error) {
      expect(error).toBeInstanceOf(ExtractionError);
      return;
    }
    throw new Error('expected extractPages to reject');
  });
});
