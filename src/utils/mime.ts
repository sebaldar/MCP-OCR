import type { SupportedMimeType } from '../schemas/base.schema';

const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PDF_MAGIC = Buffer.from('%PDF-', 'ascii');
const RIFF_MAGIC = Buffer.from('RIFF', 'ascii');
const WEBP_MAGIC = Buffer.from('WEBP', 'ascii');

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const XML_DECLARATION_MAGIC = Buffer.from('<?xml', 'ascii');

// DER encoding of OID 1.2.840.113549.1.7.2 (pkcs7-signedData), tag and
// length bytes included, exactly as it appears inside a PKCS#7 ContentInfo.
// Unlike the image/PDF formats above, PKCS#7 has no fixed-offset magic
// number (it is a nested ASN.1 SEQUENCE), so this combines the outer
// SEQUENCE tag with a bounded search for this OID near the start of the
// buffer - specific enough not to false-positive on arbitrary DER, cheap
// enough not to require a full ASN.1 parse just to recognize the format.
const DER_SEQUENCE_TAG = 0x30;
const PKCS7_SIGNED_DATA_OID = Buffer.from([
  0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x02,
]);
const PKCS7_OID_SEARCH_WINDOW = 64;

function matchesAt(buffer: Buffer, magic: Buffer, offset: number): boolean {
  if (buffer.length < offset + magic.length) {
    return false;
  }
  return buffer.subarray(offset, offset + magic.length).equals(magic);
}

/**
 * Detects the real MIME type of a document from its magic bytes, ignoring
 * any type declared by the caller. Returns null when the content does not
 * match any of the formats supported by this server.
 */
export function detectMimeType(buffer: Buffer): SupportedMimeType | null {
  if (matchesAt(buffer, JPEG_MAGIC, 0)) {
    return 'image/jpeg';
  }
  if (matchesAt(buffer, PNG_MAGIC, 0)) {
    return 'image/png';
  }
  if (matchesAt(buffer, PDF_MAGIC, 0)) {
    return 'application/pdf';
  }
  if (matchesAt(buffer, RIFF_MAGIC, 0) && matchesAt(buffer, WEBP_MAGIC, 8)) {
    return 'image/webp';
  }
  return detectXmlOrP7mMimeType(buffer);
}

// Exported separately (rather than inlined into detectMimeType) so it can
// also be used on its own to re-check the bytes recovered after unwrapping
// a .p7m envelope (see ParserExtractionStrategy), without re-running the
// image/PDF checks that can never match at that point.
export type XmlOrP7mMimeType = 'application/xml' | 'application/pkcs7-mime';

/**
 * Detects whether a document is XML or a PKCS#7 (.p7m) envelope from its
 * actual content, ignoring any type declared by the caller. Returns null
 * when the content matches neither.
 */
export function detectXmlOrP7mMimeType(buffer: Buffer): XmlOrP7mMimeType | null {
  const xmlStart = matchesAt(buffer, UTF8_BOM, 0) ? UTF8_BOM.length : 0;
  if (matchesAt(buffer, XML_DECLARATION_MAGIC, xmlStart)) {
    return 'application/xml';
  }

  if (buffer[0] === DER_SEQUENCE_TAG) {
    const searchWindow = buffer.subarray(0, PKCS7_OID_SEARCH_WINDOW);
    if (searchWindow.includes(PKCS7_SIGNED_DATA_OID)) {
      return 'application/pkcs7-mime';
    }
  }

  return null;
}
