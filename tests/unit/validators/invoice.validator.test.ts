import { describe, expect, it } from 'vitest';

import { validateEan, validateNaturaIva } from '../../../src/validators/invoice.validator';

// Real, publicly documented reference barcodes used only to exercise the
// checksum algorithm - not personal or business data.
describe('validateEan', () => {
  it('accepts a well-formed EAN-13 with a correct checksum', () => {
    expect(validateEan('4006381333931')).toBe(true);
  });

  it('rejects an EAN-13 with a corrupted checksum digit', () => {
    expect(validateEan('4006381333930')).toBe(false);
  });

  it('accepts a well-formed EAN-8', () => {
    expect(validateEan('96385074')).toBe(true);
  });

  it('accepts a well-formed UPC-A (GTIN-12)', () => {
    expect(validateEan('036000291452')).toBe(true);
  });

  it('accepts a well-formed GTIN-14', () => {
    expect(validateEan('10036000291459')).toBe(true);
  });

  it('rejects a code with an unsupported length', () => {
    expect(validateEan('123456')).toBe(false);
  });

  it('rejects a code containing non-digit characters', () => {
    expect(validateEan('400638133393X')).toBe(false);
  });

  it('rejects an empty string', () => {
    expect(validateEan('')).toBe(false);
  });
});

describe('validateNaturaIva', () => {
  it.each(['N1', 'N2.1', 'N2.2', 'N3.1', 'N3.6', 'N4', 'N5', 'N6.1', 'N6.9', 'N7'])(
    'accepts the current-specification code %s',
    (code) => {
      expect(validateNaturaIva(code)).toBe(true);
    },
  );

  it('is case-insensitive', () => {
    expect(validateNaturaIva('n1')).toBe(true);
  });

  it.each(['N2', 'N3', 'N6'])(
    'rejects the pre-2021 bare code %s (superseded by numbered sub-codes)',
    (code) => {
      expect(validateNaturaIva(code)).toBe(false);
    },
  );

  it('rejects an unrecognized code', () => {
    expect(validateNaturaIva('N9')).toBe(false);
  });

  it('rejects an empty string', () => {
    expect(validateNaturaIva('')).toBe(false);
  });
});
