import forge from 'node-forge';

export type P7mUnwrapErrorCode =
  | 'malformed_p7m'
  | 'unsupported_content_type'
  | 'missing_embedded_content';

export class P7mUnwrapError extends Error {
  readonly code: P7mUnwrapErrorCode;

  constructor(code: P7mUnwrapErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'P7mUnwrapError';
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

// The captured ASN.1 node for the embedded content is either a primitive
// OCTET STRING (its `value` is already the raw byte string) or - for large
// content, per BER - a constructed OCTET STRING made of nested OCTET STRING
// chunks that must be concatenated in order. This also transparently
// unwraps the single `[0] EXPLICIT` layer above it, which has the same
// constructed/value shape. Untyped (`rawCapture` is `any` in @types/
// node-forge) on purpose: this walks a raw ASN.1 tree, not the library's
// typed message API.
function flattenAsn1Bytes(node: unknown): string {
  if (!isRecord(node)) {
    throw new P7mUnwrapError(
      'malformed_p7m',
      'unexpected ASN.1 structure while reading the embedded content',
    );
  }
  if (node['constructed'] === false) {
    const value = node['value'];
    if (typeof value !== 'string') {
      throw new P7mUnwrapError(
        'malformed_p7m',
        'unexpected ASN.1 structure while reading the embedded content',
      );
    }
    return value;
  }
  const children = node['value'];
  if (!Array.isArray(children)) {
    throw new P7mUnwrapError(
      'malformed_p7m',
      'unexpected ASN.1 structure while reading the embedded content',
    );
  }
  return children.map(flattenAsn1Bytes).join('');
}

/**
 * Extracts the original signed file from a CAdES/PKCS#7 (.p7m) envelope.
 *
 * This deliberately does NOT verify the signature: certificate trust,
 * revocation and validity-period checks are a legal/compliance concern
 * outside this server's scope (and node-forge's own `verify()` is not
 * implemented for PKCS#7 SignedData). This function only unwraps the
 * envelope to recover the bytes that were signed, exactly as if the
 * enclosed file had been uploaded directly. The caller MUST NOT present
 * this as a verified signature to the gestionale.
 */
export function unwrapP7m(p7m: Buffer): Buffer {
  let asn1Root: forge.asn1.Asn1;
  try {
    // node-forge operates on "binary strings" (one JS char code per byte);
    // Buffer's 'binary' encoding is the matching Node-side representation.
    asn1Root = forge.asn1.fromDer(p7m.toString('binary'));
  } catch (error) {
    throw new P7mUnwrapError(
      'malformed_p7m',
      'document is not a valid DER-encoded PKCS#7 envelope',
      { cause: error },
    );
  }

  let message: forge.pkcs7.Captured<forge.pkcs7.PkcsEnvelopedData | forge.pkcs7.PkcsSignedData>;
  try {
    message = forge.pkcs7.messageFromAsn1(asn1Root);
  } catch (error) {
    throw new P7mUnwrapError(
      'malformed_p7m',
      'document is not a valid PKCS#7 ContentInfo structure',
      { cause: error },
    );
  }

  // Only SignedData (a digitally signed invoice) is a supported use case;
  // EnvelopedData/EncryptedData are encryption envelopes, not signatures,
  // and are not produced by fatturazione elettronica.
  if (!('certificates' in message)) {
    throw new P7mUnwrapError(
      'unsupported_content_type',
      'only PKCS#7 SignedData envelopes are supported',
    );
  }

  const rawCapture: unknown = message.rawCapture;
  const contentNode = isRecord(rawCapture) ? rawCapture['content'] : undefined;
  if (contentNode === undefined) {
    throw new P7mUnwrapError(
      'missing_embedded_content',
      'the PKCS#7 envelope does not contain embedded content (detached signatures are not supported)',
    );
  }

  const bytes = flattenAsn1Bytes(contentNode);
  if (bytes.length === 0) {
    throw new P7mUnwrapError(
      'missing_embedded_content',
      'the PKCS#7 envelope does not contain embedded content (detached signatures are not supported)',
    );
  }

  return Buffer.from(bytes, 'binary');
}
