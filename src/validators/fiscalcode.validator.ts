import { validateVatNumber } from './vat.validator';

// Legal entities (persona_giuridica) use an 11-digit numeric fiscal code
// that is, by law, identical to their Partita IVA and shares its checksum.
const COMPANY_CF_PATTERN = /^\d{11}$/;

// Natural persons (persona_fisica): 6 letters + 2 digits (year) + 1 month
// letter + 2 digits (day, +40 for females) + 1 letter + 3 digits (birthplace
// code) + 1 check letter.
const PERSONAL_CF_PATTERN = /^[A-Z]{6}\d{2}[A-EHLMPR-T]\d{2}[A-Z]\d{3}[A-Z]$/;

// Odd (1-indexed odd position) and even (1-indexed even position) value
// tables for the personal fiscal code checksum. By design, letters A-J
// mirror the values of digits 0-9 respectively, so the checksum stays
// consistent when a digit is transliterated to a letter (omocodia).
const ODD_VALUES: Readonly<Record<string, number>> = {
  '0': 1,
  '1': 0,
  '2': 5,
  '3': 7,
  '4': 9,
  '5': 13,
  '6': 15,
  '7': 17,
  '8': 19,
  '9': 21,
  A: 1,
  B: 0,
  C: 5,
  D: 7,
  E: 9,
  F: 13,
  G: 15,
  H: 17,
  I: 19,
  J: 21,
  K: 2,
  L: 4,
  M: 18,
  N: 20,
  O: 11,
  P: 3,
  Q: 6,
  R: 8,
  S: 12,
  T: 14,
  U: 16,
  V: 10,
  W: 22,
  X: 25,
  Y: 24,
  Z: 23,
};

const EVEN_VALUES: Readonly<Record<string, number>> = {
  '0': 0,
  '1': 1,
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  A: 0,
  B: 1,
  C: 2,
  D: 3,
  E: 4,
  F: 5,
  G: 6,
  H: 7,
  I: 8,
  J: 9,
  K: 10,
  L: 11,
  M: 12,
  N: 13,
  O: 14,
  P: 15,
  Q: 16,
  R: 17,
  S: 18,
  T: 19,
  U: 20,
  V: 21,
  W: 22,
  X: 23,
  Y: 24,
  Z: 25,
};

function validatePersonalFiscalCode(value: string): boolean {
  if (!PERSONAL_CF_PATTERN.test(value)) {
    return false;
  }

  let sum = 0;
  for (let i = 0; i < 15; i += 1) {
    const char = value[i]!;
    const isOddPosition = i % 2 === 0; // 0-indexed even -> 1-indexed odd position
    const table = isOddPosition ? ODD_VALUES : EVEN_VALUES;
    sum += table[char] ?? 0;
  }

  const expectedCheckChar = String.fromCharCode(65 + (sum % 26));
  return expectedCheckChar === value[15];
}

const VOWELS = new Set(['A', 'E', 'I', 'O', 'U']);

/** Uppercase A-Z only: diacritics folded, spaces/apostrophes dropped. */
function normalizeNamePart(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z]/g, '');
}

/**
 * The surname's 3-letter code: consonants in order, then vowels, padded
 * with X. Same rule applies to a given name with fewer than four
 * consonants.
 */
export function encodeSurname(surname: string): string {
  const letters = normalizeNamePart(surname);
  const consonants = [...letters].filter((letter) => !VOWELS.has(letter)).join('');
  const vowels = [...letters].filter((letter) => VOWELS.has(letter)).join('');
  return `${consonants}${vowels}XXX`.slice(0, 3);
}

/**
 * The given name's 3-letter code: with four or more consonants, the 1st,
 * 3rd and 4th are taken (the rule that distinguishes it from the surname);
 * otherwise it follows the surname rule.
 */
export function encodeGivenName(name: string): string {
  const letters = normalizeNamePart(name);
  const consonants = [...letters].filter((letter) => !VOWELS.has(letter));
  if (consonants.length >= 4) {
    return `${consonants[0]!}${consonants[2]!}${consonants[3]!}`;
  }
  return encodeSurname(name);
}

/**
 * Whether a 16-character personal fiscal code is consistent with a given
 * nome/cognome pair. Lets a caller that read two adjacent words off a
 * document *verify* which one is the surname instead of assuming an order
 * - and reject the pair outright when it matches neither way.
 */
export function fiscalCodeMatchesName(fiscalCode: string, nome: string, cognome: string): boolean {
  const normalized = fiscalCode.toUpperCase();
  if (normalized.length !== 16) {
    return false;
  }
  return (
    normalized.slice(0, 3) === encodeSurname(cognome) &&
    normalized.slice(3, 6) === encodeGivenName(nome)
  );
}

/**
 * Validates an Italian Codice Fiscale for either natural persons (16-char
 * algorithmic code) or legal entities (11-digit numeric code, identical to
 * their Partita IVA). Format-only failures and checksum failures both
 * return false; the caller is responsible for keeping the original value
 * and only annotating a warning (see VALIDATORI DI DOMINIO in docs/SPEC.md).
 */
export function validateFiscalCode(value: string): boolean {
  const normalized = value.toUpperCase();
  if (COMPANY_CF_PATTERN.test(normalized)) {
    return validateVatNumber(normalized);
  }
  return validatePersonalFiscalCode(normalized);
}
