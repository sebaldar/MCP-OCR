export function normalizeVatNumber(value: string): string {
  return value
    .trim()
    .toUpperCase()
    .replace(/[\s.-]/g, '')
    .replace(/^IT/, '');
}
