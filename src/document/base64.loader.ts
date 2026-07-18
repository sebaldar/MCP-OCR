import type { Base64Document } from '../schemas/base.schema';
import { detectMimeType } from '../utils/mime';
import type { Base64DocumentLoader, LoadedDocument } from './loader';
import { DocumentLoaderError } from './loader';

export class Base64Loader implements Base64DocumentLoader {
  constructor(private readonly maxFileSizeBytes: number) {}

  load(input: Base64Document): LoadedDocument {
    let data: Buffer;
    try {
      data = Buffer.from(input.data, 'base64');
    } catch (error) {
      throw new DocumentLoaderError('invalid_base64', 'unable to decode base64 document', {
        cause: error,
      });
    }

    if (data.length === 0) {
      throw new DocumentLoaderError('empty_document', 'document is empty');
    }

    if (data.length > this.maxFileSizeBytes) {
      throw new DocumentLoaderError('too_large', 'document exceeds the maximum allowed size');
    }

    const actualMimeType = detectMimeType(data);
    if (actualMimeType === null) {
      throw new DocumentLoaderError('unsupported_mime_type', 'document mime type is not supported');
    }

    if (actualMimeType !== input.mimeType) {
      throw new DocumentLoaderError(
        'mime_mismatch',
        'declared mime type does not match document content',
      );
    }

    return { data, mimeType: actualMimeType };
  }
}
