const VAT_PATTERN = /^\d{11}$/;

// Standard Italian Partita IVA checksum (Luhn-like): digits at odd
// 0-indexed positions (0,2,4,6,8) are summed as-is; digits at even
// 0-indexed positions (1,3,5,7,9) are doubled, with 9 subtracted if the
// result exceeds 9. The check digit is (10 - sum % 10) % 10.
export function validateVatNumber(value: string): boolean {
  if (!VAT_PATTERN.test(value)) {
    return false;
  }

  const digits = value.split('').map(Number);
  let sum = 0;
  for (let i = 0; i < 10; i += 1) {
    const digit = digits[i]!;
    if (i % 2 === 0) {
      sum += digit;
    } else {
      const doubled = digit * 2;
      sum += doubled > 9 ? doubled - 9 : doubled;
    }
  }

  const checkDigit = (10 - (sum % 10)) % 10;
  return checkDigit === digits[10];
}

// Codice SDI (Sistema di Interscambio): exactly 7 alphanumeric characters.
// Format-only check, no checksum digit is defined for this identifier.
const SDI_PATTERN = /^[A-Z0-9]{7}$/;

export function validateCodiceSdi(value: string): boolean {
  return SDI_PATTERN.test(value);
}
