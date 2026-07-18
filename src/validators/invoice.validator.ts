// EAN-8, UPC-A/GTIN-12, EAN-13 and GTIN-14 are all valid lengths for the
// "codice EAN" printed on a line item.
const VALID_EAN_LENGTHS = new Set([8, 12, 13, 14]);
const DIGITS_ONLY_PATTERN = /^\d+$/;

/**
 * Validates an EAN/GTIN barcode (EAN-8, UPC-A, EAN-13 or GTIN-14) using the
 * GS1 General Specifications check digit algorithm: starting from the
 * rightmost data digit (i.e. everything but the last, check, digit),
 * weights alternate 3/1. The same formula applies unchanged across all
 * four lengths, so a single implementation covers them.
 */
export function validateEan(value: string): boolean {
  if (!DIGITS_ONLY_PATTERN.test(value) || !VALID_EAN_LENGTHS.has(value.length)) {
    return false;
  }

  const digits = value.split('').map(Number);
  const checkDigit = digits[digits.length - 1]!;
  const dataDigits = digits.slice(0, -1);

  let sum = 0;
  for (let i = 0; i < dataDigits.length; i += 1) {
    const positionFromRight = dataDigits.length - 1 - i;
    const weight = positionFromRight % 2 === 0 ? 3 : 1;
    sum += dataDigits[i]! * weight;
  }

  const computedCheckDigit = (10 - (sum % 10)) % 10;
  return computedCheckDigit === checkDigit;
}

// The complete "Natura" code set from the current (2021+) FatturaPA
// technical specification: N2, N3 and N6 were split into sub-codes
// (N2.1/N2.2, N3.1-N3.6, N6.1-N6.9) in that revision. Documents produced
// under the older, pre-2021 specification may still use the bare N2/N3/N6
// codes; those are intentionally treated as invalid here (they surface as
// a warning, never as a discarded value - see validateNaturaIva's callers).
const VALID_NATURA_IVA_CODES = new Set([
  'N1',
  'N2.1',
  'N2.2',
  'N3.1',
  'N3.2',
  'N3.3',
  'N3.4',
  'N3.5',
  'N3.6',
  'N4',
  'N5',
  'N6.1',
  'N6.2',
  'N6.3',
  'N6.4',
  'N6.5',
  'N6.6',
  'N6.7',
  'N6.8',
  'N6.9',
  'N7',
]);

/**
 * Validates a FatturaPA "Natura" (VAT exemption/exclusion reason) code
 * against the current technical specification's fixed code set.
 */
export function validateNaturaIva(value: string): boolean {
  return VALID_NATURA_IVA_CODES.has(value.toUpperCase());
}
