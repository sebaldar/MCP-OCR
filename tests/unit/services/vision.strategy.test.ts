import { z } from 'zod';
import { describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

import type { LoadedDocument } from '../../../src/document/loader';
import type { PdfRenderer } from '../../../src/document/pdf.renderer';
import type { VisionImage, VisionProvider } from '../../../src/providers/vision.provider';
import { VisionProviderError } from '../../../src/providers/vision.provider';
import { confidenceFieldsSchema, confidenceSchema, warningsSchema } from '../../../src/schemas/base.schema';
import type { ExtractionStrategyContext } from '../../../src/services/extraction-strategy';
import { VisionExtractionStrategy } from '../../../src/services/vision.strategy';

const testOutputSchema = z.object({
  value: z.string().nullable(),
  confidence: confidenceSchema,
  confidence_fields: confidenceFieldsSchema,
  warnings: warningsSchema,
});
type TestOutput = z.infer<typeof testOutputSchema>;

function pageOutput(overrides: Partial<TestOutput> = {}): TestOutput {
  return { value: null, confidence: 1, confidence_fields: {}, warnings: [], ...overrides };
}

function context(): ExtractionStrategyContext<TestOutput> {
  return {
    systemPrompt: 'system prompt',
    schema: testOutputSchema,
    onRetry: () => {
      // not exercised by these tests
    },
  };
}

function fakePdfRenderer(): { render: Mock<(pdf: Buffer) => Promise<VisionImage[]>> } & PdfRenderer {
  const render = vi.fn<(pdf: Buffer) => Promise<VisionImage[]>>();
  return { render } as unknown as { render: Mock<(pdf: Buffer) => Promise<VisionImage[]>> } & PdfRenderer;
}

function fakeVisionProvider(): { extract: Mock<VisionProvider['extract']> } & VisionProvider {
  const extract = vi.fn<VisionProvider['extract']>();
  return { extract };
}

describe('VisionExtractionStrategy', () => {
  it('sends a non-PDF document straight to the vision provider as a single page', async () => {
    const pdfRenderer = fakePdfRenderer();
    const visionProvider = fakeVisionProvider();
    visionProvider.extract.mockResolvedValue({ rawText: JSON.stringify(pageOutput({ value: 'ok' })) });
    const strategy = new VisionExtractionStrategy(pdfRenderer, visionProvider, 3);
    const loaded: LoadedDocument = { data: Buffer.from('image-bytes'), mimeType: 'image/png' };

    const pages = await strategy.extractPages([loaded], context());

    expect(pages).toEqual([pageOutput({ value: 'ok' })]);
    expect(pdfRenderer.render).not.toHaveBeenCalled();
  });

  it('renders a PDF into pages before calling the vision provider on each one', async () => {
    const pdfRenderer = fakePdfRenderer();
    const visionProvider = fakeVisionProvider();
    pdfRenderer.render.mockResolvedValue([
      { data: Buffer.from('p1'), mimeType: 'image/png' },
      { data: Buffer.from('p2'), mimeType: 'image/png' },
    ]);
    visionProvider.extract
      .mockResolvedValueOnce({ rawText: JSON.stringify(pageOutput({ value: 'p1' })) })
      .mockResolvedValueOnce({ rawText: JSON.stringify(pageOutput({ value: 'p2' })) });
    const strategy = new VisionExtractionStrategy(pdfRenderer, visionProvider, 3);
    const loaded: LoadedDocument = { data: Buffer.from('%PDF-fake'), mimeType: 'application/pdf' };

    const pages = await strategy.extractPages([loaded], context());

    expect(pages).toEqual([pageOutput({ value: 'p1' }), pageOutput({ value: 'p2' })]);
  });

  it('flattens multiple document parts (e.g. fronte/retro) into one ordered page sequence', async () => {
    const pdfRenderer = fakePdfRenderer();
    const visionProvider = fakeVisionProvider();
    visionProvider.extract
      .mockResolvedValueOnce({ rawText: JSON.stringify(pageOutput({ value: 'front' })) })
      .mockResolvedValueOnce({ rawText: JSON.stringify(pageOutput({ value: 'back' })) });
    const strategy = new VisionExtractionStrategy(pdfRenderer, visionProvider, 3);
    const front: LoadedDocument = { data: Buffer.from('front-bytes'), mimeType: 'image/png' };
    const back: LoadedDocument = { data: Buffer.from('back-bytes'), mimeType: 'image/jpeg' };

    const pages = await strategy.extractPages([front, back], context());

    expect(pages).toEqual([pageOutput({ value: 'front' }), pageOutput({ value: 'back' })]);
    expect(pdfRenderer.render).not.toHaveBeenCalled();
    expect(visionProvider.extract).toHaveBeenCalledTimes(2);
  });

  it('does not retry a budget-truncated answer, which would be cut at the same place', async () => {
    const pdfRenderer = fakePdfRenderer();
    const visionProvider = fakeVisionProvider();
    visionProvider.extract.mockRejectedValue(
      new VisionProviderError('output_truncated', 'output was cut off'),
    );
    const strategy = new VisionExtractionStrategy(pdfRenderer, visionProvider, 3);
    const loaded: LoadedDocument = { data: Buffer.from('image'), mimeType: 'image/png' };

    await expect(strategy.extractPages([loaded], context())).rejects.toMatchObject({
      code: 'output_truncated',
    });
    expect(visionProvider.extract).toHaveBeenCalledTimes(1);
  });

  // Defensive-only: ExtractionService's selectStrategy never routes
  // xml/pkcs7-mime to this strategy (see extraction.service.ts), but the
  // guard exists precisely so a future routing bug fails loudly here
  // instead of silently mislabeling structured-document bytes as a photo
  // sent to the vision provider.
  it('rejects a non-image, non-PDF mime type instead of sending it to the vision provider', async () => {
    const pdfRenderer = fakePdfRenderer();
    const visionProvider = fakeVisionProvider();
    const strategy = new VisionExtractionStrategy(pdfRenderer, visionProvider, 3);
    const loaded: LoadedDocument = { data: Buffer.from('<?xml?>'), mimeType: 'application/xml' };

    await expect(strategy.extractPages([loaded], context())).rejects.toMatchObject({
      code: 'unsupported_mime_type_for_tool',
    });
    expect(visionProvider.extract).not.toHaveBeenCalled();
  });
});

describe('VisionExtractionStrategy Retry-After', () => {
  it('does not call the provider again before the requested wait has elapsed', async () => {
    vi.useFakeTimers();
    try {
      const visionProvider = fakeVisionProvider();
      const page = { value: 'ok', confidence: 1, confidence_fields: {}, warnings: [] };
      visionProvider.extract
        .mockRejectedValueOnce(
          new VisionProviderError('rate_limited', 'slow down', { retryAfterMs: 5000 }),
        )
        .mockResolvedValue({ rawText: JSON.stringify(page) });

      const result = new VisionExtractionStrategy(fakePdfRenderer(), visionProvider, 3).extractPages(
        [{ data: Buffer.from('image'), mimeType: 'image/png' }],
        { systemPrompt: '', schema: testOutputSchema, onRetry: () => undefined },
      );

      await vi.advanceTimersByTimeAsync(4999);
      expect(visionProvider.extract.mock.calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(result).resolves.toEqual([page]);
      expect(visionProvider.extract.mock.calls).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
