import { createHash } from 'node:crypto';

/**
 * SHA-256 hex digest of a document buffer. Used exclusively as a
 * non-reversible technical identifier in logs (see docs/SPEC.md "HASH");
 * never logged alongside the document content itself, and not used for
 * caching (caching is explicitly out of scope for now).
 */
export function sha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}
