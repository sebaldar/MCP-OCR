import { describe, expect, it } from 'vitest';

import { isValidCap, normalizeAddress } from '../../../src/normalizers/address';
import { normalizeCompanyName } from '../../../src/normalizers/company';
import { isValidEmailFormat, normalizeEmailAddress } from '../../../src/normalizers/email';
import { normalizePhoneNumber } from '../../../src/normalizers/phone';
import { normalizeVatNumber } from '../../../src/normalizers/vat';

describe('normalizeCompanyName', () => {
  it('trims and collapses internal whitespace', () => {
    expect(normalizeCompanyName('  Acme   S.p.A.  ')).toBe('Acme S.p.A.');
  });
});

describe('normalizeVatNumber', () => {
  it('trims, uppercases, strips separators and the IT prefix', () => {
    expect(normalizeVatNumber(' it 123.456-789 03 ')).toBe('12345678903');
  });

  it('strips a leading IT country prefix', () => {
    expect(normalizeVatNumber('IT12345678903')).toBe('12345678903');
  });

  it('leaves a bare numeric VAT number unchanged', () => {
    expect(normalizeVatNumber('12345678903')).toBe('12345678903');
  });
});

describe('normalizePhoneNumber', () => {
  it('strips spaces, parentheses and dashes', () => {
    expect(normalizePhoneNumber(' +39 (02) 1234-5678 ')).toBe('+390212345678');
  });
});

describe('email normalizer/validator', () => {
  it('normalizes to lowercase and trims', () => {
    expect(normalizeEmailAddress('  Info@Example.COM ')).toBe('info@example.com');
  });

  it('accepts a well-formed email address', () => {
    expect(isValidEmailFormat('info@example.com')).toBe(true);
  });

  it('rejects an address missing the @', () => {
    expect(isValidEmailFormat('info-example.com')).toBe(false);
  });

  it('rejects an address missing a domain extension', () => {
    expect(isValidEmailFormat('info@example')).toBe(false);
  });
});

describe('normalizeAddress', () => {
  it('trims and collapses whitespace in every field independently', () => {
    const result = normalizeAddress({
      via: '  Via   Roma  ',
      civico: ' 12 ',
      cap: ' 00100 ',
      comune: '  Roma ',
      provincia: ' rm ',
      nazione: ' Italia ',
    });
    expect(result).toEqual({
      via: 'Via Roma',
      civico: '12',
      cap: '00100',
      comune: 'Roma',
      provincia: 'RM',
      nazione: 'Italia',
    });
  });

  it('turns an empty/whitespace-only field into null instead of an empty string', () => {
    const result = normalizeAddress({
      via: '   ',
      civico: null,
      cap: null,
      comune: null,
      provincia: null,
      nazione: null,
    });
    expect(result.via).toBeNull();
    expect(result.civico).toBeNull();
    expect(result.provincia).toBeNull();
  });

  it('preserves null fields as null', () => {
    const result = normalizeAddress({
      via: null,
      civico: null,
      cap: null,
      comune: null,
      provincia: null,
      nazione: null,
    });
    expect(result).toEqual({
      via: null,
      civico: null,
      cap: null,
      comune: null,
      provincia: null,
      nazione: null,
    });
  });
});

describe('isValidCap', () => {
  it('accepts a 5-digit CAP', () => {
    expect(isValidCap('00100')).toBe(true);
  });

  it('rejects a CAP with the wrong number of digits', () => {
    expect(isValidCap('001')).toBe(false);
  });

  it('rejects a CAP containing non-digit characters', () => {
    expect(isValidCap('00A00')).toBe(false);
  });
});
