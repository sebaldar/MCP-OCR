import { describe, expect, it } from 'vitest';

import {
  confidenceFieldsSchema,
  confidenceSchema,
  documentInputOrPartsSchema,
  documentInputSchema,
  extractionOutputBaseSchema,
} from '../../../src/schemas/base.schema';

describe('documentInputSchema', () => {
  it('accepts a well-formed base64 document', () => {
    const result = documentInputSchema.safeParse({
      type: 'base64',
      data: 'aGVsbG8=',
      mimeType: 'image/png',
    });
    expect(result.success).toBe(true);
  });

  it('accepts a well-formed https URL document', () => {
    const result = documentInputSchema.safeParse({
      type: 'url',
      url: 'https://example.com/doc.pdf',
    });
    expect(result.success).toBe(true);
  });

  it('rejects a URL document using the http scheme', () => {
    const result = documentInputSchema.safeParse({
      type: 'url',
      url: 'http://example.com/doc.pdf',
    });
    expect(result.success).toBe(false);
  });

  it('rejects base64 data containing characters outside the base64 alphabet', () => {
    const result = documentInputSchema.safeParse({
      type: 'base64',
      data: 'not-valid-base64!!!',
      mimeType: 'image/png',
    });
    expect(result.success).toBe(false);
  });

  it('rejects empty base64 data', () => {
    const result = documentInputSchema.safeParse({
      type: 'base64',
      data: '',
      mimeType: 'image/png',
    });
    expect(result.success).toBe(false);
  });

  it('rejects an unsupported declared mimeType', () => {
    const result = documentInputSchema.safeParse({
      type: 'base64',
      data: 'aGVsbG8=',
      mimeType: 'image/gif',
    });
    expect(result.success).toBe(false);
  });

  it('rejects a discriminant value other than base64 or url', () => {
    const result = documentInputSchema.safeParse({ type: 'path', path: '/tmp/doc.png' });
    expect(result.success).toBe(false);
  });

  it('rejects a completely malformed input', () => {
    expect(documentInputSchema.safeParse(null).success).toBe(false);
    expect(documentInputSchema.safeParse('a string').success).toBe(false);
    expect(documentInputSchema.safeParse({}).success).toBe(false);
  });
});

describe('documentInputOrPartsSchema', () => {
  const validPart = { type: 'base64' as const, data: 'aGVsbG8=', mimeType: 'image/png' as const };

  it('accepts a single document, exactly like documentInputSchema', () => {
    expect(documentInputOrPartsSchema.safeParse(validPart).success).toBe(true);
  });

  it('accepts a non-empty array of parts (e.g. fronte/retro)', () => {
    expect(documentInputOrPartsSchema.safeParse([validPart, validPart]).success).toBe(true);
  });

  it('rejects an empty array', () => {
    expect(documentInputOrPartsSchema.safeParse([]).success).toBe(false);
  });

  it('rejects an array exceeding the defensive schema-level ceiling', () => {
    expect(documentInputOrPartsSchema.safeParse(Array(21).fill(validPart)).success).toBe(false);
  });

  it('accepts an array right at the defensive schema-level ceiling', () => {
    expect(documentInputOrPartsSchema.safeParse(Array(20).fill(validPart)).success).toBe(true);
  });

  it('rejects an array containing one invalid part', () => {
    const invalidPart = { type: 'base64' as const, data: '', mimeType: 'image/png' as const };
    expect(documentInputOrPartsSchema.safeParse([validPart, invalidPart]).success).toBe(false);
  });

  it('rejects a completely malformed input', () => {
    expect(documentInputOrPartsSchema.safeParse(null).success).toBe(false);
    expect(documentInputOrPartsSchema.safeParse({}).success).toBe(false);
  });
});

describe('confidenceSchema', () => {
  it.each([0, 0.5, 1])('accepts %s as a valid confidence value', (value) => {
    expect(confidenceSchema.safeParse(value).success).toBe(true);
  });

  it.each([-0.1, 1.1, 2])('rejects %s as out of the [0,1] range', (value) => {
    expect(confidenceSchema.safeParse(value).success).toBe(false);
  });
});

describe('confidenceFieldsSchema', () => {
  it('accepts a map of field names to valid confidence values', () => {
    const result = confidenceFieldsSchema.safeParse({ nome: 0.9, partita_iva: 0.4 });
    expect(result.success).toBe(true);
  });

  it('rejects a map containing an out-of-range confidence value', () => {
    const result = confidenceFieldsSchema.safeParse({ nome: 1.5 });
    expect(result.success).toBe(false);
  });
});

describe('extractionOutputBaseSchema', () => {
  it('accepts a valid base extraction output', () => {
    const result = extractionOutputBaseSchema.safeParse({
      confidence: 0.8,
      confidence_fields: { nome: 0.8 },
      warnings: ['some warning'],
    });
    expect(result.success).toBe(true);
  });

  it('rejects an output missing required fields', () => {
    const result = extractionOutputBaseSchema.safeParse({ confidence: 0.8 });
    expect(result.success).toBe(false);
  });

  it('rejects warnings that are not strings', () => {
    const result = extractionOutputBaseSchema.safeParse({
      confidence: 0.8,
      confidence_fields: {},
      warnings: [42],
    });
    expect(result.success).toBe(false);
  });
});
