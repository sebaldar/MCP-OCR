import forge from 'node-forge';
import { beforeAll, describe, expect, it } from 'vitest';

import { P7mUnwrapError, unwrapP7m } from '../../../src/document/p7m.unwrapper';

// Generates a real CMS SignedData (.p7m) envelope entirely in-process with
// node-forge (already a project dependency), so these tests need no
// external tool (openssl) and no fixture files. The key pair/certificate
// are ephemeral and used only to produce a structurally valid envelope -
// they carry no identity of any kind.
let keys: forge.pki.rsa.KeyPair;
let cert: forge.pki.Certificate;

beforeAll(() => {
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
});

function signPkcs7(content: string, options: { detached?: boolean } = {}): Buffer {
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
  p7.sign(options);
  const der = forge.asn1.toDer(p7.toAsn1()).getBytes();
  return Buffer.from(der, 'binary');
}

describe('unwrapP7m', () => {
  it('extracts the original content from a real CMS SignedData envelope', () => {
    const content = '<?xml version="1.0"?><FatturaElettronica><Test>hello</Test></FatturaElettronica>';
    const p7m = signPkcs7(content);

    const unwrapped = unwrapP7m(p7m);

    expect(unwrapped.toString('utf-8')).toBe(content);
  });

  it('rejects a detached signature (no embedded content)', () => {
    const p7m = signPkcs7('some content', { detached: true });

    expect(() => unwrapP7m(p7m)).toThrow(P7mUnwrapError);
    let caught: unknown;
    try {
      unwrapP7m(p7m);
    } catch (error) {
      caught = error;
    }
    expect((caught as P7mUnwrapError).code).toBe('missing_embedded_content');
  });

  it('rejects a buffer that is not valid DER', () => {
    const garbage = Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04]);

    let caught: unknown;
    try {
      unwrapP7m(garbage);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(P7mUnwrapError);
    expect((caught as P7mUnwrapError).code).toBe('malformed_p7m');
  });

  it('rejects a well-formed ASN.1 structure that is not a PKCS#7 ContentInfo', () => {
    const notContentInfo = forge.asn1.toDer(
      forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.INTEGER, false, String.fromCharCode(1)),
    ).getBytes();

    let caught: unknown;
    try {
      unwrapP7m(Buffer.from(notContentInfo, 'binary'));
    } catch (error) {
      caught = error;
    }
    expect((caught as P7mUnwrapError).code).toBe('malformed_p7m');
  });
});
