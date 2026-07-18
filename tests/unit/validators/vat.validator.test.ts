import { describe, expect, it } from 'vitest';

import { validateCodiceSdi, validateVatNumber } from '../../../src/validators/vat.validator';

// Synthetic Partita IVA values with a checksum independently verified via a
// standalone reimplementation of the standard algorithm (not the one under
// test) - never a real, personal/business-identifying number.
describe('validateVatNumber', () => {
  it('accepts a well-formed number with a correct checksum', () => {
    expect(validateVatNumber('12345678903')).toBe(true);
  });

  it('accepts the all-zeros edge case (checksum digit is also 0)', () => {
    expect(validateVatNumber('00000000000')).toBe(true);
  });

  it('rejects a well-formed number with an incorrect checksum', () => {
    expect(validateVatNumber('12345678901')).toBe(false);
  });

  it('rejects a number that is too short', () => {
    expect(validateVatNumber('1234567890')).toBe(false);
  });

  it('rejects a number that is too long', () => {
    expect(validateVatNumber('123456789034')).toBe(false);
  });

  it('rejects a value containing non-digit characters', () => {
    expect(validateVatNumber('1234567890A')).toBe(false);
  });

  it('rejects an empty string', () => {
    expect(validateVatNumber('')).toBe(false);
  });
});

describe('validateCodiceSdi', () => {
  it('accepts a 7-character alphanumeric code', () => {
    expect(validateCodiceSdi('ABC1234')).toBe(true);
  });

  it('accepts the generic fallback code "0000000"', () => {
    expect(validateCodiceSdi('0000000')).toBe(true);
  });

  it('rejects a code shorter than 7 characters', () => {
    expect(validateCodiceSdi('ABC123')).toBe(false);
  });

  it('rejects a code longer than 7 characters', () => {
    expect(validateCodiceSdi('ABC12345')).toBe(false);
  });

  it('rejects a code containing lowercase letters', () => {
    expect(validateCodiceSdi('abc1234')).toBe(false);
  });

  it('rejects a code containing symbols', () => {
    expect(validateCodiceSdi('ABC-123')).toBe(false);
  });
});
