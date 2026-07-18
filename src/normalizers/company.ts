export function normalizeCompanyName(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}
