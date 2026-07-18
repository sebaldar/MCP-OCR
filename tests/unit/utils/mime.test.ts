import { describe, expect, it } from 'vitest';

import { detectMimeType, detectXmlOrP7mMimeType } from '../../../src/utils/mime';

// DER encoding of OID 1.2.840.113549.1.7.2 (pkcs7-signedData), tag and
// length included - see PKCS7_SIGNED_DATA_OID in src/utils/mime.ts.
const PKCS7_SIGNED_DATA_OID_BYTES = [0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x02];

describe('detectMimeType', () => {
  it('detects JPEG from its magic bytes', () => {
    const buffer = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from('rest')]);
    expect(detectMimeType(buffer)).toBe('image/jpeg');
  });

  it('detects PNG from its magic bytes', () => {
    const buffer = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from('rest'),
    ]);
    expect(detectMimeType(buffer)).toBe('image/png');
  });

  it('detects PDF from its magic bytes', () => {
    const buffer = Buffer.from('%PDF-1.7\n...');
    expect(detectMimeType(buffer)).toBe('application/pdf');
  });

  it('detects WEBP from its RIFF/WEBP magic bytes', () => {
    const buffer = Buffer.concat([
      Buffer.from('RIFF', 'ascii'),
      Buffer.from([0x00, 0x00, 0x00, 0x00]),
      Buffer.from('WEBP', 'ascii'),
    ]);
    expect(detectMimeType(buffer)).toBe('image/webp');
  });

  it('returns null for an unsupported or unknown format', () => {
    expect(detectMimeType(Buffer.from('just some plain text'))).toBeNull();
  });

  it('returns null for a RIFF container that is not WEBP', () => {
    const buffer = Buffer.concat([
      Buffer.from('RIFF', 'ascii'),
      Buffer.from([0x00, 0x00, 0x00, 0x00]),
      Buffer.from('AVI ', 'ascii'),
    ]);
    expect(detectMimeType(buffer)).toBeNull();
  });

  it('returns null for a buffer too short to contain any magic bytes', () => {
    expect(detectMimeType(Buffer.from([0x00]))).toBeNull();
  });

  it('returns null for an empty buffer', () => {
    expect(detectMimeType(Buffer.alloc(0))).toBeNull();
  });

  it('detects XML from its declaration', () => {
    const buffer = Buffer.from('<?xml version="1.0" encoding="UTF-8"?><Foo/>', 'utf-8');
    expect(detectMimeType(buffer)).toBe('application/xml');
  });

  it('detects a PKCS#7 (.p7m) envelope from its ASN.1 structure', () => {
    const buffer = Buffer.from([0x30, 0x10, ...PKCS7_SIGNED_DATA_OID_BYTES, 0x00, 0x00, 0x00]);
    expect(detectMimeType(buffer)).toBe('application/pkcs7-mime');
  });
});

describe('detectXmlOrP7mMimeType', () => {
  it('detects a bare XML declaration', () => {
    const buffer = Buffer.from('<?xml version="1.0"?><Foo/>', 'utf-8');
    expect(detectXmlOrP7mMimeType(buffer)).toBe('application/xml');
  });

  it('detects an XML declaration preceded by a UTF-8 BOM', () => {
    const buffer = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('<?xml version="1.0"?><Foo/>', 'utf-8'),
    ]);
    expect(detectXmlOrP7mMimeType(buffer)).toBe('application/xml');
  });

  it('detects a PKCS#7 SEQUENCE containing the signedData OID near the start', () => {
    const buffer = Buffer.from([0x30, 0x10, ...PKCS7_SIGNED_DATA_OID_BYTES, 0x00, 0x00, 0x00]);
    expect(detectXmlOrP7mMimeType(buffer)).toBe('application/pkcs7-mime');
  });

  it('does not false-positive on an arbitrary DER SEQUENCE without the signedData OID', () => {
    const buffer = Buffer.from([0x30, 0x03, 0x02, 0x01, 0x01]);
    expect(detectXmlOrP7mMimeType(buffer)).toBeNull();
  });

  it('does not match the signedData OID outside the search window', () => {
    const padding = Buffer.alloc(64, 0x01);
    const buffer = Buffer.concat([Buffer.from([0x30]), padding, Buffer.from(PKCS7_SIGNED_DATA_OID_BYTES)]);
    expect(detectXmlOrP7mMimeType(buffer)).toBeNull();
  });

  it('returns null for plain HTML that is not an XML declaration', () => {
    expect(detectXmlOrP7mMimeType(Buffer.from('<html><body>hi</body></html>', 'utf-8'))).toBeNull();
  });

  it('returns null for an empty buffer', () => {
    expect(detectXmlOrP7mMimeType(Buffer.alloc(0))).toBeNull();
  });
});
