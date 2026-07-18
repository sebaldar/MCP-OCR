// Shared by both `email` and `pec` fields: a PEC address is, format-wise,
// an ordinary email address hosted by a certified provider, so the same
// syntactic check applies to both.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmailAddress(value: string): string {
  return value.trim().toLowerCase();
}

export function isValidEmailFormat(value: string): boolean {
  return EMAIL_PATTERN.test(value);
}
