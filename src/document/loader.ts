import type {
  Base64Document,
  DocumentInput,
  SupportedMimeType,
  UrlDocument,
} from '../schemas/base.schema';

export interface LoadedDocument {
  readonly data: Buffer;
  readonly mimeType: SupportedMimeType;
}

export type DocumentLoaderErrorCode =
  | 'ssrf_blocked'
  | 'unreachable'
  | 'download_timeout'
  | 'too_large'
  | 'empty_document'
  | 'unsupported_mime_type'
  | 'mime_mismatch'
  | 'invalid_base64';

export class DocumentLoaderError extends Error {
  readonly code: DocumentLoaderErrorCode;

  constructor(code: DocumentLoaderErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'DocumentLoaderError';
    this.code = code;
  }
}

// Declared here (not imported from base64.loader.ts / url.loader.ts) so
// that this file never depends on the concrete strategies: the concrete
// classes depend on this file's contract, never the other way round. This
// keeps the module graph acyclic while still giving CompositeDocumentLoader
// something concrete to type its constructor against.
export interface Base64DocumentLoader {
  load(input: Base64Document): LoadedDocument | Promise<LoadedDocument>;
}

export interface UrlDocumentLoader {
  load(input: UrlDocument, signal?: AbortSignal): Promise<LoadedDocument>;
}

export interface DocumentLoader {
  load(input: DocumentInput, signal?: AbortSignal): Promise<LoadedDocument>;
}

export class CompositeDocumentLoader implements DocumentLoader {
  constructor(
    private readonly base64Loader: Base64DocumentLoader,
    private readonly urlLoader: UrlDocumentLoader,
  ) {}

  async load(input: DocumentInput, signal?: AbortSignal): Promise<LoadedDocument> {
    if (input.type === 'base64') {
      return this.base64Loader.load(input);
    }
    return this.urlLoader.load(input, signal);
  }
}
