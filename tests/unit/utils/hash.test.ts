import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { sha256Hex } from '../../../src/utils/hash';

describe('sha256Hex', () => {
  it('matches the well-known SHA-256 digest for an empty buffer', () => {
    expect(sha256Hex(Buffer.alloc(0))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });

  it('matches node:crypto computed independently for arbitrary content', () => {
    const data = Buffer.from('mcp-ocr-anagrafica test payload', 'utf8');
    const expected = createHash('sha256').update(data).digest('hex');
    expect(sha256Hex(data)).toBe(expected);
  });

  it('produces a 64-character lowercase hex digest', () => {
    const digest = sha256Hex(Buffer.from('some document bytes'));
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is deterministic for identical content', () => {
    const data = Buffer.from('same content');
    expect(sha256Hex(data)).toBe(sha256Hex(Buffer.from(data)));
  });

  it('produces different digests for different content', () => {
    expect(sha256Hex(Buffer.from('a'))).not.toBe(sha256Hex(Buffer.from('b')));
  });
});
