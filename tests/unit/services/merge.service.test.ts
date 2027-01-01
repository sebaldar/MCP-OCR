import { describe, expect, it } from 'vitest';

import { MergeService } from '../../../src/services/merge.service';

interface TestPage {
  readonly partita_iva: string | null;
  readonly ragione_sociale: string | null;
  readonly indirizzo: { readonly cap: string | null };
  readonly confidence: number;
  readonly confidence_fields: Record<string, number>;
  readonly warnings: string[];
}

function page(overrides: Partial<TestPage> = {}): TestPage {
  return {
    partita_iva: null,
    ragione_sociale: null,
    indirizzo: { cap: null },
    confidence: 0,
    confidence_fields: {},
    warnings: [],
    ...overrides,
  };
}

describe('MergeService.merge', () => {
  const mergeService = new MergeService();

  it('throws when given an empty list of page results', () => {
    expect(() => mergeService.merge([])).toThrow();
  });

  it('returns the single page unchanged when there is only one page', () => {
    const only = page({
      partita_iva: '12345678903',
      confidence: 0.7,
      confidence_fields: { partita_iva: 0.7 },
    });
    expect(mergeService.merge([only])).toBe(only);
  });

  it('picks the value with the higher confidence when pages disagree on a field', () => {
    const low = page({ ragione_sociale: 'Acme Srl', confidence_fields: { ragione_sociale: 0.3 } });
    const high = page({ ragione_sociale: 'Acme S.r.l.', confidence_fields: { ragione_sociale: 0.9 } });

    const merged = mergeService.merge([low, high]);

    expect(merged.ragione_sociale).toBe('Acme S.r.l.');
    expect(merged.confidence_fields.ragione_sociale).toBe(0.9);
  });

  it('ignores a page where the field is null/absent, even if that page comes first', () => {
    const nullPage = page({ ragione_sociale: null });
    const valuePage = page({ ragione_sociale: 'Acme Srl', confidence_fields: { ragione_sociale: 0.5 } });

    const merged = mergeService.merge([nullPage, valuePage]);
    expect(merged.ragione_sociale).toBe('Acme Srl');
  });

  it('leaves a field null in the result when every page has it null', () => {
    const merged = mergeService.merge([page(), page()]);
    expect(merged.ragione_sociale).toBeNull();
    expect(merged.confidence_fields.ragione_sociale).toBeUndefined();
  });

  it('adds a conflict warning when an identifying field has different non-null values across pages', () => {
    const first = page({ partita_iva: '12345678903', confidence_fields: { partita_iva: 0.5 } });
    const second = page({ partita_iva: '00000000000', confidence_fields: { partita_iva: 0.9 } });

    const merged = mergeService.merge([first, second], ['partita_iva']);

    expect(merged.warnings).toEqual(
      expect.arrayContaining([expect.stringContaining('partita_iva')]),
    );
    expect(merged.warnings.some((w) => w.includes('12345678903') && w.includes('00000000000'))).toBe(
      true,
    );
  });

  it('does not warn when the identifying field agrees across pages', () => {
    const first = page({ partita_iva: '12345678903', confidence_fields: { partita_iva: 0.5 } });
    const second = page({ partita_iva: '12345678903', confidence_fields: { partita_iva: 0.9 } });

    const merged = mergeService.merge([first, second], ['partita_iva']);
    expect(merged.warnings).toHaveLength(0);
  });

  it('does not warn about a field not listed as identifying', () => {
    const first = page({ ragione_sociale: 'Acme', confidence_fields: { ragione_sociale: 0.5 } });
    const second = page({ ragione_sociale: 'Acme Srl', confidence_fields: { ragione_sociale: 0.9 } });

    const merged = mergeService.merge([first, second]);
    expect(merged.warnings).toHaveLength(0);
  });

  it('merges nested (dot-path) fields correctly', () => {
    const first = page({ indirizzo: { cap: '00100' }, confidence_fields: { 'indirizzo.cap': 0.4 } });
    const second = page({ indirizzo: { cap: '00199' }, confidence_fields: { 'indirizzo.cap': 0.8 } });

    const merged = mergeService.merge([first, second]);
    expect(merged.indirizzo.cap).toBe('00199');
  });

  it('unions and deduplicates warnings carried over from individual pages', () => {
    const first = page({ warnings: ['a', 'shared'] });
    const second = page({ warnings: ['b', 'shared'] });

    const merged = mergeService.merge([first, second]);
    expect(new Set(merged.warnings)).toEqual(new Set(['a', 'b', 'shared']));
  });

  it('sets the global confidence to the minimum of the winning per-field confidences', () => {
    const first = page({
      partita_iva: '12345678903',
      ragione_sociale: 'Acme',
      confidence_fields: { partita_iva: 0.9, ragione_sociale: 0.3 },
    });

    const merged = mergeService.merge([first, page()]);
    expect(merged.confidence).toBe(0.3);
  });

  it('sets the global confidence to 0 when no field had a non-null winner', () => {
    const merged = mergeService.merge([page(), page()]);
    expect(merged.confidence).toBe(0);
  });

  it('ignores a "__proto__"-prefixed field name instead of polluting Object.prototype', () => {
    const malicious = page({
      confidence_fields: { '__proto__.polluted': 0.9 },
    });
    // The field's value can't even be expressed on the plain TestPage shape
    // (there is nothing legitimately addressable at that path), so the
    // attack only needs the confidence_fields key to be present.
    const merged = mergeService.merge([malicious, page()]);

    expect(merged.confidence_fields).not.toHaveProperty('__proto__.polluted');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('ignores "constructor" and "prototype" field segments', () => {
    const malicious = page({
      ragione_sociale: 'Acme',
      confidence_fields: { constructor: 0.9, 'prototype.x': 0.9, ragione_sociale: 0.9 },
    });

    const merged = mergeService.merge([malicious, page()]);

    expect(merged.confidence_fields).toEqual({ ragione_sociale: 0.9 });
    expect(merged.ragione_sociale).toBe('Acme');
  });
});

describe('MergeService.merge with list fields', () => {
  interface ListPage {
    readonly righe: readonly { readonly descrizione: string }[];
    readonly confidence: number;
    readonly confidence_fields: Record<string, number>;
    readonly warnings: string[];
  }

  function listPage(
    descriptions: readonly string[],
    confidence: number,
    warnings: string[] = [],
  ): ListPage {
    return {
      righe: descriptions.map((descrizione) => ({ descrizione })),
      confidence,
      confidence_fields: Object.fromEntries(
        descriptions.map((_, index) => [`righe.${String(index)}.descrizione`, confidence]),
      ),
      warnings,
    };
  }

  const mergeService = new MergeService();

  it.each([
    ['higher', 0.95],
    ['equal', 0.9],
    ['lower', 0.8],
  ])('appends items in page order when the second page has %s confidence', (_label, second) => {
    const merged = mergeService.merge([listPage(['A', 'B'], 0.9), listPage(['C'], second)]);

    expect(merged.righe.map((riga) => riga.descrizione)).toEqual(['A', 'B', 'C']);
    expect(merged.confidence_fields).toEqual({
      'righe.0.descrizione': 0.9,
      'righe.1.descrizione': 0.9,
      'righe.2.descrizione': second,
    });
    expect(merged.confidence).toBe(Math.min(0.9, second));
  });

  it('keeps items when another page has none, and does not mutate the input pages', () => {
    const first = listPage(['A'], 0.9);
    const merged = mergeService.merge([first, listPage([], 0.9), listPage(['B'], 0.9)]);

    expect(merged.righe).toEqual([{ descrizione: 'A' }, { descrizione: 'B' }]);
    expect(first.righe).toHaveLength(1);
  });

  it('shifts item indices in warnings so they point at the merged list', () => {
    const merged = mergeService.merge([
      listPage(['A', 'B'], 0.9, ['righe.0.ean "1" failed checksum validation']),
      listPage(['C'], 0.9, ['righe.0.ean "1" failed checksum validation', 'cedente.x']),
    ]);

    expect(merged.warnings).toEqual([
      'righe.0.ean "1" failed checksum validation',
      'righe.2.ean "1" failed checksum validation',
      'cedente.x',
    ]);
  });

  it('drops a confidence entry for an item that does not exist on its page', () => {
    const first = {
      ...listPage(['A'], 0.9),
      confidence_fields: { 'righe.0.descrizione': 0.9, 'righe.1.descrizione': 0.1 },
    };
    const merged = mergeService.merge([first, listPage(['B'], 0.8)]);

    expect(merged.confidence_fields).toEqual({
      'righe.0.descrizione': 0.9,
      'righe.1.descrizione': 0.8,
    });
  });
});
