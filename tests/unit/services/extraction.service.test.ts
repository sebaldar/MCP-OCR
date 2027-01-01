import { z } from 'zod';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

import type { LoadedDocument, DocumentLoader } from '../../../src/document/loader';
import type { PdfRenderer } from '../../../src/document/pdf.renderer';
import { VisionProviderError } from '../../../src/providers/vision.provider';
import type { VisionImage, VisionProvider } from '../../../src/providers/vision.provider';
import { confidenceFieldsSchema, confidenceSchema, warningsSchema } from '../../../src/schemas/base.schema';
import type { DocumentInput, OcrProviderName } from '../../../src/schemas/base.schema';
import type { ExtractionStrategy } from '../../../src/services/extraction-strategy';
import { ExtractionService } from '../../../src/services/extraction.service';
import type { MergeService } from '../../../src/services/merge.service';
import { ParserExtractionStrategy } from '../../../src/services/parser.strategy';
import { VisionExtractionStrategy } from '../../../src/services/vision.strategy';
import { sha256Hex } from '../../../src/utils/hash';
import type { Logger } from '../../../src/utils/logger';

const testOutputSchema = z.object({
  value: z.string().nullable(),
  confidence: confidenceSchema,
  confidence_fields: confidenceFieldsSchema,
  warnings: warningsSchema,
});
type TestOutput = z.infer<typeof testOutputSchema>;

const DOCUMENT: DocumentInput = { type: 'base64', data: 'aGVsbG8=', mimeType: 'image/png' };

// Most tests here are about the pipeline, not about provider selection, so
// they wire a single vision strategy registered as the default provider -
// i.e. exactly what a request that names no provider gets. Selection itself
// is covered by its own describe block below.
const DEFAULT_PROVIDER: OcrProviderName = 'ionos';
// Longer than any fake-timer advance below, so it only fires where intended.
const EXTRACTION_TIMEOUT_MS = 600_000;

function visionStrategies(
  strategy: ExtractionStrategy,
): ReadonlyMap<OcrProviderName, ExtractionStrategy> {
  return new Map([[DEFAULT_PROVIDER, strategy]]);
}

function fakeLoader(loaded: LoadedDocument): { load: Mock<() => Promise<LoadedDocument>> } & DocumentLoader {
  const load = vi.fn<() => Promise<LoadedDocument>>().mockResolvedValue(loaded);
  return { load };
}

function fakePdfRenderer(): { render: Mock<(pdf: Buffer) => Promise<VisionImage[]>> } & PdfRenderer {
  const render = vi.fn<(pdf: Buffer) => Promise<VisionImage[]>>();
  return { render } as unknown as { render: Mock<(pdf: Buffer) => Promise<VisionImage[]>> } & PdfRenderer;
}

function fakeVisionProvider(): { extract: Mock<VisionProvider['extract']> } & VisionProvider {
  const extract = vi.fn<VisionProvider['extract']>();
  return { extract };
}

function fakeMergeService(
  result: TestOutput,
): { merge: Mock<(pages: readonly TestOutput[], fields?: readonly string[]) => TestOutput> } & MergeService {
  const merge = vi
    .fn<(pages: readonly TestOutput[], fields?: readonly string[]) => TestOutput>()
    .mockReturnValue(result);
  return { merge } as unknown as {
    merge: Mock<(pages: readonly TestOutput[], fields?: readonly string[]) => TestOutput>;
  } & MergeService;
}

function fakeLogger(): { info: Mock; error: Mock } & Logger {
  return { info: vi.fn(), error: vi.fn() } as unknown as { info: Mock; error: Mock } & Logger;
}

function pageOutput(overrides: Partial<TestOutput> = {}): TestOutput {
  return { value: null, confidence: 1, confidence_fields: {}, warnings: [], ...overrides };
}

function noSleepRetryDelay(): void {
  // ExtractionService wires retryWithBackoff with real setTimeout-based
  // sleeps; fake timers let retry tests run without incurring the actual
  // exponential-backoff delays.
  vi.useFakeTimers();
}

async function flushRetryTimers(): Promise<void> {
  await vi.advanceTimersByTimeAsync(30000);
}

describe('ExtractionService', () => {
  let documentLoader: ReturnType<typeof fakeLoader>;
  let pdfRenderer: ReturnType<typeof fakePdfRenderer>;
  let visionProvider: ReturnType<typeof fakeVisionProvider>;
  let logger: ReturnType<typeof fakeLogger>;
  const loadedImage: LoadedDocument = { data: Buffer.from('image-bytes'), mimeType: 'image/png' };

  beforeEach(() => {
    documentLoader = fakeLoader(loadedImage);
    pdfRenderer = fakePdfRenderer();
    visionProvider = fakeVisionProvider();
    logger = fakeLogger();
  });

  it('runs the full single-image pipeline and returns the merge result', async () => {
    const merged = pageOutput({ value: 'final' });
    const mergeService = fakeMergeService(merged);
    const service = new ExtractionService(
      documentLoader,
      visionStrategies(new VisionExtractionStrategy(pdfRenderer, visionProvider, 3)),
      DEFAULT_PROVIDER,
      new ParserExtractionStrategy(),
      mergeService,
      4,
      EXTRACTION_TIMEOUT_MS,
      logger,
    );
    visionProvider.extract.mockResolvedValue({ rawText: JSON.stringify(pageOutput({ value: 'page' })) });

    const result = await service.extractStructuredData(
      DOCUMENT,
      'system prompt',
      testOutputSchema,
      'extract_test',
    );

    expect(result).toBe(merged);
    expect(pdfRenderer.render).not.toHaveBeenCalled();
    expect(mergeService.merge).toHaveBeenCalledWith([pageOutput({ value: 'page' })], []);
  });

  it('renders and processes every PDF page, then merges all of them', async () => {
    const pdfLoaded: LoadedDocument = { data: Buffer.from('%PDF-fake'), mimeType: 'application/pdf' };
    documentLoader = fakeLoader(pdfLoaded);
    const merged = pageOutput({ value: 'merged' });
    const mergeService = fakeMergeService(merged);
    const service = new ExtractionService(
      documentLoader,
      visionStrategies(new VisionExtractionStrategy(pdfRenderer, visionProvider, 3)),
      DEFAULT_PROVIDER,
      new ParserExtractionStrategy(),
      mergeService,
      4,
      EXTRACTION_TIMEOUT_MS,
      logger,
    );
    pdfRenderer.render.mockResolvedValue([
      { data: Buffer.from('page1'), mimeType: 'image/png' },
      { data: Buffer.from('page2'), mimeType: 'image/png' },
    ]);
    visionProvider.extract
      .mockResolvedValueOnce({ rawText: JSON.stringify(pageOutput({ value: 'p1' })) })
      .mockResolvedValueOnce({ rawText: JSON.stringify(pageOutput({ value: 'p2' })) });

    const result = await service.extractStructuredData(
      DOCUMENT,
      'system prompt',
      testOutputSchema,
      'extract_test',
      { identifyingFields: ['value'] },
    );

    expect(result).toBe(merged);
    expect(visionProvider.extract).toHaveBeenCalledTimes(2);
    expect(mergeService.merge).toHaveBeenCalledWith(
      [pageOutput({ value: 'p1' }), pageOutput({ value: 'p2' })],
      ['value'],
    );
  });

  it('applies postProcess to every page result before merging', async () => {
    const mergeService = fakeMergeService(pageOutput({ value: 'irrelevant' }));
    const service = new ExtractionService(
      documentLoader,
      visionStrategies(new VisionExtractionStrategy(pdfRenderer, visionProvider, 3)),
      DEFAULT_PROVIDER,
      new ParserExtractionStrategy(),
      mergeService,
      4,
      EXTRACTION_TIMEOUT_MS,
      logger,
    );
    visionProvider.extract.mockResolvedValue({ rawText: JSON.stringify(pageOutput({ value: 'raw' })) });

    await service.extractStructuredData(DOCUMENT, 'system prompt', testOutputSchema, 'extract_test', {
      postProcess: (page) => ({ ...page, value: `${page.value ?? ''}-processed` }),
    });

    expect(mergeService.merge).toHaveBeenCalledWith(
      [pageOutput({ value: 'raw-processed' })],
      [],
    );
  });

  it('rejects with ExtractionError("invalid_json") when the provider returns non-JSON text', async () => {
    const mergeService = fakeMergeService(pageOutput());
    const service = new ExtractionService(
      documentLoader,
      visionStrategies(new VisionExtractionStrategy(pdfRenderer, visionProvider, 3)),
      DEFAULT_PROVIDER,
      new ParserExtractionStrategy(),
      mergeService,
      4,
      EXTRACTION_TIMEOUT_MS,
      logger,
    );
    visionProvider.extract.mockResolvedValue({ rawText: 'this is not JSON' });

    await expect(
      service.extractStructuredData(DOCUMENT, 'system prompt', testOutputSchema, 'extract_test'),
    ).rejects.toMatchObject({ code: 'invalid_json' });
    expect(visionProvider.extract).toHaveBeenCalledTimes(1);
  });

  it('rejects with ExtractionError("schema_validation_failed") when the JSON does not match the schema', async () => {
    const mergeService = fakeMergeService(pageOutput());
    const service = new ExtractionService(
      documentLoader,
      visionStrategies(new VisionExtractionStrategy(pdfRenderer, visionProvider, 3)),
      DEFAULT_PROVIDER,
      new ParserExtractionStrategy(),
      mergeService,
      4,
      EXTRACTION_TIMEOUT_MS,
      logger,
    );
    visionProvider.extract.mockResolvedValue({ rawText: JSON.stringify({ unrelated: true }) });

    await expect(
      service.extractStructuredData(DOCUMENT, 'system prompt', testOutputSchema, 'extract_test'),
    ).rejects.toMatchObject({ code: 'schema_validation_failed' });
    expect(visionProvider.extract).toHaveBeenCalledTimes(1);
  });

  it('strips a ```json code fence from the provider output before parsing', async () => {
    const mergeService = fakeMergeService(pageOutput({ value: 'fenced' }));
    const service = new ExtractionService(
      documentLoader,
      visionStrategies(new VisionExtractionStrategy(pdfRenderer, visionProvider, 3)),
      DEFAULT_PROVIDER,
      new ParserExtractionStrategy(),
      mergeService,
      4,
      EXTRACTION_TIMEOUT_MS,
      logger,
    );
    const fenced = `\`\`\`json\n${JSON.stringify(pageOutput({ value: 'fenced' }))}\n\`\`\``;
    visionProvider.extract.mockResolvedValue({ rawText: fenced });

    await service.extractStructuredData(DOCUMENT, 'system prompt', testOutputSchema, 'extract_test');

    expect(mergeService.merge).toHaveBeenCalledWith([pageOutput({ value: 'fenced' })], []);
  });

  it('retries a transient VisionProviderError up to maxRetries and eventually succeeds', async () => {
    noSleepRetryDelay();
    try {
      const mergeService = fakeMergeService(pageOutput({ value: 'recovered' }));
      const service = new ExtractionService(
        documentLoader,
        visionStrategies(new VisionExtractionStrategy(pdfRenderer, visionProvider, 3)),
        DEFAULT_PROVIDER,
        new ParserExtractionStrategy(),
        mergeService,
        4,
        EXTRACTION_TIMEOUT_MS,
        logger,
      );
      visionProvider.extract
        .mockRejectedValueOnce(new VisionProviderError('unavailable', 'try again'))
        .mockRejectedValueOnce(new VisionProviderError('timeout', 'try again'))
        .mockResolvedValueOnce({ rawText: JSON.stringify(pageOutput({ value: 'recovered' })) });

      const pending = service.extractStructuredData(
        DOCUMENT,
        'system prompt',
        testOutputSchema,
        'extract_test',
      );
      await flushRetryTimers();
      await pending;

      expect(visionProvider.extract).toHaveBeenCalledTimes(3);
      const [logPayload] = logger.info.mock.calls[0] as [Record<string, unknown>];
      expect(logPayload.retryCount).toBe(2);
      expect(logPayload.outcome).toBe('success');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not retry a non-transient VisionProviderError', async () => {
    const mergeService = fakeMergeService(pageOutput());
    const service = new ExtractionService(
      documentLoader,
      visionStrategies(new VisionExtractionStrategy(pdfRenderer, visionProvider, 3)),
      DEFAULT_PROVIDER,
      new ParserExtractionStrategy(),
      mergeService,
      4,
      EXTRACTION_TIMEOUT_MS,
      logger,
    );
    visionProvider.extract.mockRejectedValue(new VisionProviderError('invalid_request', 'bad input'));

    await expect(
      service.extractStructuredData(DOCUMENT, 'system prompt', testOutputSchema, 'extract_test'),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    expect(visionProvider.extract).toHaveBeenCalledTimes(1);
  });

  it('gives up after exhausting the retry budget on a persistently transient error', async () => {
    noSleepRetryDelay();
    try {
      const mergeService = fakeMergeService(pageOutput());
      const service = new ExtractionService(
        documentLoader,
        visionStrategies(new VisionExtractionStrategy(pdfRenderer, visionProvider, 2)),
        DEFAULT_PROVIDER,
        new ParserExtractionStrategy(),
        mergeService,
        4,
        EXTRACTION_TIMEOUT_MS,
        logger,
      );
      visionProvider.extract.mockRejectedValue(new VisionProviderError('timeout', 'always slow'));

      const pending = expect(
        service.extractStructuredData(DOCUMENT, 'system prompt', testOutputSchema, 'extract_test'),
      ).rejects.toMatchObject({ code: 'timeout' });
      await flushRetryTimers();
      await pending;

      expect(visionProvider.extract).toHaveBeenCalledTimes(3); // 1 initial + 2 retries
      const [logPayload] = logger.error.mock.calls[0] as [Record<string, unknown>];
      expect(logPayload.retryCount).toBe(2);
      expect(logPayload.outcome).toBe('VisionProviderError');
    } finally {
      vi.useRealTimers();
    }
  });

  it('logs a failure outcome (without a document hash) when the document loader itself fails', async () => {
    const failingLoad = vi.fn<() => Promise<LoadedDocument>>().mockRejectedValue(new Error('boom'));
    documentLoader = { load: failingLoad };
    const mergeService = fakeMergeService(pageOutput());
    const service = new ExtractionService(
      documentLoader,
      visionStrategies(new VisionExtractionStrategy(pdfRenderer, visionProvider, 3)),
      DEFAULT_PROVIDER,
      new ParserExtractionStrategy(),
      mergeService,
      4,
      EXTRACTION_TIMEOUT_MS,
      logger,
    );

    await expect(
      service.extractStructuredData(DOCUMENT, 'system prompt', testOutputSchema, 'extract_test'),
    ).rejects.toThrow('boom');

    expect(visionProvider.extract).not.toHaveBeenCalled();
    expect(pdfRenderer.render).not.toHaveBeenCalled();
    const [logPayload] = logger.error.mock.calls[0] as [Record<string, unknown>];
    expect(logPayload.documentHash).toBeUndefined();
    expect(logPayload.outcome).toBe('Error');
  });

  it('logs the SHA-256 hash of the loaded document on success', async () => {
    const mergeService = fakeMergeService(pageOutput());
    const service = new ExtractionService(
      documentLoader,
      visionStrategies(new VisionExtractionStrategy(pdfRenderer, visionProvider, 3)),
      DEFAULT_PROVIDER,
      new ParserExtractionStrategy(),
      mergeService,
      4,
      EXTRACTION_TIMEOUT_MS,
      logger,
    );
    visionProvider.extract.mockResolvedValue({ rawText: JSON.stringify(pageOutput()) });

    await service.extractStructuredData(DOCUMENT, 'system prompt', testOutputSchema, 'extract_test');

    const [logPayload] = logger.info.mock.calls[0] as [Record<string, unknown>];
    expect(logPayload.documentHash).toBe(sha256Hex(loadedImage.data));
    expect(logPayload.tool).toBe('extract_test');
    expect(typeof logPayload.durationMs).toBe('number');
  });

  it('generates a distinct requestId for each call', async () => {
    const mergeService = fakeMergeService(pageOutput());
    const service = new ExtractionService(
      documentLoader,
      visionStrategies(new VisionExtractionStrategy(pdfRenderer, visionProvider, 3)),
      DEFAULT_PROVIDER,
      new ParserExtractionStrategy(),
      mergeService,
      4,
      EXTRACTION_TIMEOUT_MS,
      logger,
    );
    visionProvider.extract.mockResolvedValue({ rawText: JSON.stringify(pageOutput()) });

    await service.extractStructuredData(DOCUMENT, 'system prompt', testOutputSchema, 'extract_test');
    await service.extractStructuredData(DOCUMENT, 'system prompt', testOutputSchema, 'extract_test');

    const [firstPayload] = logger.info.mock.calls[0] as [Record<string, unknown>];
    const [secondPayload] = logger.info.mock.calls[1] as [Record<string, unknown>];
    expect(firstPayload.requestId).toEqual(expect.any(String));
    expect(firstPayload.requestId).not.toBe(secondPayload.requestId);
  });

  describe('strategy selection', () => {
    // Fakes standing in for VisionExtractionStrategy/ParserExtractionStrategy,
    // so selectStrategy's mime-type-based routing can be verified in
    // isolation from either strategy's own internal behavior (already
    // covered by vision.strategy.test.ts / parser.strategy.test.ts).
    function fakeStrategy(): {
      extractPages: Mock<ExtractionStrategy['extractPages']>;
    } & ExtractionStrategy {
      const extractPages = vi
        .fn<ExtractionStrategy['extractPages']>()
        .mockResolvedValue([pageOutput({ value: 'from-strategy' })]);
      return { extractPages } as unknown as {
        extractPages: Mock<ExtractionStrategy['extractPages']>;
      } & ExtractionStrategy;
    }

    it.each([
      ['image/png' as const, 'vision'],
      ['application/pdf' as const, 'vision'],
      ['application/xml' as const, 'parser'],
      ['application/pkcs7-mime' as const, 'parser'],
    ])('routes mime type %s to the %s strategy', async (mimeType, expected) => {
      documentLoader = fakeLoader({ data: Buffer.from('bytes'), mimeType });
      const visionStrategy = fakeStrategy();
      const parserStrategy = fakeStrategy();
      const mergeService = fakeMergeService(pageOutput({ value: 'merged' }));
      const service = new ExtractionService(
        documentLoader,
        visionStrategies(visionStrategy),
        DEFAULT_PROVIDER,
        parserStrategy,
        mergeService,
        4,
        EXTRACTION_TIMEOUT_MS,
        logger,
      );

      await service.extractStructuredData(DOCUMENT, 'system prompt', testOutputSchema, 'extract_test');

      expect(visionStrategy.extractPages).toHaveBeenCalledTimes(expected === 'vision' ? 1 : 0);
      expect(parserStrategy.extractPages).toHaveBeenCalledTimes(expected === 'parser' ? 1 : 0);
    });

    it('threads parseStructuredDocument through to the selected strategy', async () => {
      documentLoader = fakeLoader({ data: Buffer.from('bytes'), mimeType: 'application/xml' });
      const visionStrategy = fakeStrategy();
      const parserStrategy = fakeStrategy();
      const mergeService = fakeMergeService(pageOutput());
      const service = new ExtractionService(
        documentLoader,
        visionStrategies(visionStrategy),
        DEFAULT_PROVIDER,
        parserStrategy,
        mergeService,
        4,
        EXTRACTION_TIMEOUT_MS,
        logger,
      );
      const mapper = (bytes: Buffer): unknown => ({ raw: bytes.toString('utf-8') });

      await service.extractStructuredData(DOCUMENT, 'system prompt', testOutputSchema, 'extract_test', {
        parseStructuredDocument: mapper,
      });

      const [, passedContext] = parserStrategy.extractPages.mock.calls[0]!;
      expect(passedContext.parseStructuredDocument).toBe(mapper);
    });
  });

  describe('provider selection', () => {
    function fakeStrategy(): {
      extractPages: Mock<ExtractionStrategy['extractPages']>;
    } & ExtractionStrategy {
      const extractPages = vi
        .fn<ExtractionStrategy['extractPages']>()
        .mockResolvedValue([pageOutput({ value: 'from-strategy' })]);
      return { extractPages } as unknown as {
        extractPages: Mock<ExtractionStrategy['extractPages']>;
      } & ExtractionStrategy;
    }

    interface Fixture {
      readonly service: ExtractionService;
      readonly anthropic: ReturnType<typeof fakeStrategy>;
      readonly ionos: ReturnType<typeof fakeStrategy>;
      readonly parser: ReturnType<typeof fakeStrategy>;
    }

    // A deployment with both providers configured and `ionos` as the
    // default, i.e. the shape a request's `provider` field selects from.
    function bothProviders(
      available: readonly OcrProviderName[] = ['anthropic', 'ionos'],
    ): Fixture {
      const anthropic = fakeStrategy();
      const ionos = fakeStrategy();
      const parser = fakeStrategy();
      const strategies = new Map<OcrProviderName, ExtractionStrategy>(
        available.map((provider) => [provider, provider === 'ionos' ? ionos : anthropic]),
      );
      const service = new ExtractionService(
        documentLoader,
        strategies,
        'ionos',
        parser,
        fakeMergeService(pageOutput({ value: 'merged' })),
        4,
        EXTRACTION_TIMEOUT_MS,
        logger,
      );
      return { service, anthropic, ionos, parser };
    }

    it('uses the default provider when the input names none', async () => {
      const { service, anthropic, ionos } = bothProviders();

      await service.extractStructuredData(
        DOCUMENT,
        'system prompt',
        testOutputSchema,
        'extract_test',
      );

      expect(ionos.extractPages).toHaveBeenCalledTimes(1);
      expect(anthropic.extractPages).not.toHaveBeenCalled();
    });

    it('uses the provider named in the input, overriding the default', async () => {
      const { service, anthropic, ionos } = bothProviders();

      await service.extractStructuredData(
        DOCUMENT,
        'system prompt',
        testOutputSchema,
        'extract_test',
        { provider: 'anthropic' },
      );

      expect(anthropic.extractPages).toHaveBeenCalledTimes(1);
      expect(ionos.extractPages).not.toHaveBeenCalled();
    });

    it('rejects with provider_not_configured when the named provider is unavailable', async () => {
      const { service, ionos } = bothProviders(['ionos']);

      await expect(
        service.extractStructuredData(DOCUMENT, 'system prompt', testOutputSchema, 'extract_test', {
          provider: 'anthropic',
        }),
      ).rejects.toMatchObject({ code: 'provider_not_configured' });
      expect(ionos.extractPages).not.toHaveBeenCalled();
    });

    it('ignores the named provider for structured documents, which reach none', async () => {
      documentLoader = fakeLoader({ data: Buffer.from('<xml/>'), mimeType: 'application/xml' });
      const { service, parser } = bothProviders(['ionos']);

      await service.extractStructuredData(
        DOCUMENT,
        'system prompt',
        testOutputSchema,
        'extract_test',
        {
          provider: 'anthropic',
        },
      );

      expect(parser.extractPages).toHaveBeenCalledTimes(1);
    });
  });

  describe('multi-part documents (e.g. fronte/retro)', () => {
    function fakeStrategy(): {
      extractPages: Mock<ExtractionStrategy['extractPages']>;
    } & ExtractionStrategy {
      const extractPages = vi
        .fn<ExtractionStrategy['extractPages']>()
        .mockResolvedValue([pageOutput({ value: 'from-strategy' })]);
      return { extractPages } as unknown as {
        extractPages: Mock<ExtractionStrategy['extractPages']>;
      } & ExtractionStrategy;
    }

    function fakeSequentialLoader(
      parts: readonly LoadedDocument[],
    ): { load: Mock<() => Promise<LoadedDocument>> } & DocumentLoader {
      const load = vi.fn<() => Promise<LoadedDocument>>();
      for (const part of parts) {
        load.mockResolvedValueOnce(part);
      }
      return { load };
    }

    it('loads every part and passes them all to the vision strategy', async () => {
      const front: LoadedDocument = { data: Buffer.from('front'), mimeType: 'image/png' };
      const back: LoadedDocument = { data: Buffer.from('back'), mimeType: 'image/jpeg' };
      documentLoader = fakeSequentialLoader([front, back]);
      const visionStrategy = fakeStrategy();
      const parserStrategy = fakeStrategy();
      const mergeService = fakeMergeService(pageOutput({ value: 'merged' }));
      const service = new ExtractionService(
        documentLoader,
        visionStrategies(visionStrategy),
        DEFAULT_PROVIDER,
        parserStrategy,
        mergeService,
        4,
        EXTRACTION_TIMEOUT_MS,
        logger,
      );

      await service.extractStructuredData(
        [DOCUMENT, DOCUMENT],
        'system prompt',
        testOutputSchema,
        'extract_test',
      );

      expect(documentLoader.load).toHaveBeenCalledTimes(2);
      const [loadedArg] = visionStrategy.extractPages.mock.calls[0]!;
      expect(loadedArg).toEqual([front, back]);
    });

    it('rejects with too_many_document_parts when the array exceeds the configured maximum', async () => {
      const visionStrategy = fakeStrategy();
      const parserStrategy = fakeStrategy();
      const mergeService = fakeMergeService(pageOutput());
      const service = new ExtractionService(
        documentLoader,
        visionStrategies(visionStrategy),
        DEFAULT_PROVIDER,
        parserStrategy,
        mergeService,
        2,
        EXTRACTION_TIMEOUT_MS,
        logger,
      );

      await expect(
        service.extractStructuredData(
          [DOCUMENT, DOCUMENT, DOCUMENT],
          'system prompt',
          testOutputSchema,
          'extract_test',
        ),
      ).rejects.toMatchObject({ code: 'too_many_document_parts' });
      expect(visionStrategy.extractPages).not.toHaveBeenCalled();
    });

    it('rejects with mixed_or_unsupported_document_parts when a part is not an image', async () => {
      const image: LoadedDocument = { data: Buffer.from('image'), mimeType: 'image/png' };
      const pdf: LoadedDocument = { data: Buffer.from('%PDF-fake'), mimeType: 'application/pdf' };
      documentLoader = fakeSequentialLoader([image, pdf]);
      const visionStrategy = fakeStrategy();
      const parserStrategy = fakeStrategy();
      const mergeService = fakeMergeService(pageOutput());
      const service = new ExtractionService(
        documentLoader,
        visionStrategies(visionStrategy),
        DEFAULT_PROVIDER,
        parserStrategy,
        mergeService,
        4,
        EXTRACTION_TIMEOUT_MS,
        logger,
      );

      await expect(
        service.extractStructuredData(
          [DOCUMENT, DOCUMENT],
          'system prompt',
          testOutputSchema,
          'extract_test',
        ),
      ).rejects.toMatchObject({ code: 'mixed_or_unsupported_document_parts' });
      expect(visionStrategy.extractPages).not.toHaveBeenCalled();
    });

    it('logs a single hash combining every part, on success', async () => {
      const front: LoadedDocument = { data: Buffer.from('front'), mimeType: 'image/png' };
      const back: LoadedDocument = { data: Buffer.from('back'), mimeType: 'image/jpeg' };
      documentLoader = fakeSequentialLoader([front, back]);
      const visionStrategy = fakeStrategy();
      const parserStrategy = fakeStrategy();
      const mergeService = fakeMergeService(pageOutput());
      const service = new ExtractionService(
        documentLoader,
        visionStrategies(visionStrategy),
        DEFAULT_PROVIDER,
        parserStrategy,
        mergeService,
        4,
        EXTRACTION_TIMEOUT_MS,
        logger,
      );

      await service.extractStructuredData(
        [DOCUMENT, DOCUMENT],
        'system prompt',
        testOutputSchema,
        'extract_test',
      );

      const [logPayload] = logger.info.mock.calls[0] as [Record<string, unknown>];
      expect(logPayload.documentHash).toBe(sha256Hex(Buffer.concat([front.data, back.data])));
    });

    it('still accepts a single document (no array) exactly as before', async () => {
      const merged = pageOutput({ value: 'merged' });
      const mergeService = fakeMergeService(merged);
      const service = new ExtractionService(
        documentLoader,
        visionStrategies(new VisionExtractionStrategy(pdfRenderer, visionProvider, 3)),
        DEFAULT_PROVIDER,
        new ParserExtractionStrategy(),
        mergeService,
        4,
        EXTRACTION_TIMEOUT_MS,
        logger,
      );
      visionProvider.extract.mockResolvedValue({ rawText: JSON.stringify(pageOutput({ value: 'page' })) });

      const result = await service.extractStructuredData(
        DOCUMENT,
        'system prompt',
        testOutputSchema,
        'extract_test',
      );

      expect(result).toBe(merged);
    });
  });
});

describe('ExtractionService overall deadline', () => {
  function serviceWith(
    loader: DocumentLoader,
    extract: VisionProvider['extract'],
    timeoutMs: number,
  ): ExtractionService {
    return new ExtractionService(
      loader,
      visionStrategies(new VisionExtractionStrategy(fakePdfRenderer(), { extract }, 3)),
      DEFAULT_PROVIDER,
      new ParserExtractionStrategy(),
      fakeMergeService(pageOutput()),
      4,
      timeoutMs,
      fakeLogger(),
    );
  }
  const image: LoadedDocument = { data: Buffer.from('image'), mimeType: 'image/png' };

  it('fails with extraction_timeout and aborts the provider call in progress', async () => {
    let signal: AbortSignal | undefined;
    const service = serviceWith(
      fakeLoader(image),
      (request) => {
        signal = request.signal;
        return new Promise(() => undefined);
      },
      30,
    );

    await expect(
      service.extractStructuredData(DOCUMENT, 'p', testOutputSchema, 'extract_test'),
    ).rejects.toMatchObject({ code: 'extraction_timeout' });
    expect(signal?.aborted).toBe(true);
  });

  it('covers all pages together and starts no further call after the deadline', async () => {
    let calls = 0;
    const service = serviceWith(
      fakeLoader(image),
      ({ signal }) => {
        calls += 1;
        return new Promise((resolve, reject) => {
          setTimeout(() => resolve({ rawText: JSON.stringify(pageOutput()) }), 60);
          // Retryable on purpose: the deadline must also stop the retries.
          signal?.addEventListener('abort', () =>
            reject(new VisionProviderError('timeout', 'aborted')),
          );
        });
      },
      90,
    );

    await expect(
      service.extractStructuredData(
        [DOCUMENT, DOCUMENT, DOCUMENT],
        'p',
        testOutputSchema,
        'extract_test',
      ),
    ).rejects.toMatchObject({ code: 'extraction_timeout' });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(calls).toBe(2);
  });

  it('covers the document download', async () => {
    const service = serviceWith(
      { load: () => new Promise(() => undefined) },
      () => Promise.reject(new Error('must not be called')),
      30,
    );
    await expect(
      service.extractStructuredData(DOCUMENT, 'p', testOutputSchema, 'extract_test'),
    ).rejects.toMatchObject({ code: 'extraction_timeout' });
  });
});
