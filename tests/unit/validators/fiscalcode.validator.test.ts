import { describe, expect, it } from 'vitest';

import { validateFiscalCode } from '../../../src/validators/fiscalcode.validator';

// "RSSMRA85T10A562S" is the textbook example Codice Fiscale used throughout
// Italian technical documentation to illustrate the personal-CF algorithm
// (a synthetic teaching value, never issued to a real person); its check
// letter was independently re-derived from the official odd/even tables
// rather than copied from the implementation under test.
describe('validateFiscalCode', () => {
  it('accepts a well-formed personal fiscal code with a correct check letter', () => {
    expect(validateFiscalCode('RSSMRA85T10A562S')).toBe(true);
  });

  it('is case-insensitive for personal fiscal codes', () => {
    expect(validateFiscalCode('rssmra85t10a562s')).toBe(true);
  });

  it('rejects a personal fiscal code with an incorrect check letter', () => {
    expect(validateFiscalCode('RSSMRA85T10A562A')).toBe(false);
  });

  it('rejects a personal fiscal code with a malformed pattern', () => {
    expect(validateFiscalCode('RSSMRA85T10A56SS')).toBe(false);
  });

  it('rejects a personal fiscal code that is too short', () => {
    expect(validateFiscalCode('RSSMRA85T10A562')).toBe(false);
  });

  it('accepts an 11-digit legal-entity fiscal code with a valid VAT-style checksum', () => {
    expect(validateFiscalCode('12345678903')).toBe(true);
  });

  it('rejects an 11-digit legal-entity fiscal code with an invalid checksum', () => {
    expect(validateFiscalCode('12345678901')).toBe(false);
  });

  it('rejects an empty string', () => {
    expect(validateFiscalCode('')).toBe(false);
  });

  it('rejects a value that is neither a valid 11-digit nor a valid 16-char pattern', () => {
    expect(validateFiscalCode('NOT-A-VALID-CF')).toBe(false);
  });
});
