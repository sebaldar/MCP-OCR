import { describe, expect, it } from 'vitest';

import { Base64Loader } from '../../../src/document/base64.loader';
import { DocumentLoaderError, type DocumentLoaderErrorCode } from '../../../src/document/loader';
import type { Base64Document } from '../../../src/schemas/base.schema';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

function pngBuffer(totalBytes = 32): Buffer {
  return Buffer.concat([PNG_MAGIC, Buffer.alloc(Math.max(0, totalBytes - PNG_MAGIC.length))]);
}

function toBase64Document(data: Buffer, mimeType: Base64Document['mimeType']): Base64Document {
  return { type: 'base64', data: data.toString('base64'), mimeType };
}

function expectDocumentLoaderErrorCode(fn: () => unknown, code: DocumentLoaderErrorCode): void {
  try {
    fn();
  } catch (error: unknown) {
    if (error instanceof DocumentLoaderError) {
      expect(error.code).toBe(code);
      return;
    }
    throw error;
  }
  throw new Error('expected function to throw a DocumentLoaderError');
}

describe('Base64Loader', () => {
  it('loads a valid document whose declared MIME type matches its magic bytes', () => {
    const loader = new Base64Loader(1024 * 1024);
    const data = pngBuffer();

    const result = loader.load(toBase64Document(data, 'image/png'));

    expect(result.mimeType).toBe('image/png');
    expect(result.data.equals(data)).toBe(true);
  });

  it('throws mime_mismatch when the declared type does not match the real content', () => {
    const loader = new Base64Loader(1024 * 1024);
    const data = pngBuffer();

    expectDocumentLoaderErrorCode(
      () => loader.load(toBase64Document(data, 'image/jpeg')),
      'mime_mismatch',
    );
  });

  it('throws unsupported_mime_type when the content matches no known format', () => {
    const loader = new Base64Loader(1024 * 1024);
    const data = Buffer.from('this is plain text, not an image', 'utf8');

    expectDocumentLoaderErrorCode(
      () => loader.load(toBase64Document(data, 'image/png')),
      'unsupported_mime_type',
    );
  });

  it('throws empty_document when the decoded content is empty', () => {
    const loader = new Base64Loader(1024 * 1024);

    expectDocumentLoaderErrorCode(
      () => loader.load({ type: 'base64', data: '', mimeType: 'image/png' }),
      'empty_document',
    );
  });

  it('throws too_large when the decoded content exceeds the configured limit', () => {
    const loader = new Base64Loader(10);
    const data = pngBuffer(64);

    expectDocumentLoaderErrorCode(
      () => loader.load(toBase64Document(data, 'image/png')),
      'too_large',
    );
  });

  it('accepts a JPEG document at exactly the size limit', () => {
    const data = Buffer.concat([JPEG_MAGIC, Buffer.alloc(7)]);
    const loader = new Base64Loader(data.length);

    const result = loader.load(toBase64Document(data, 'image/jpeg'));
    expect(result.mimeType).toBe('image/jpeg');
  });
});
