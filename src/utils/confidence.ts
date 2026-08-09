/**
 * Builds the dotted-path confidence map the vision prompt produces (e.g.
 * "cedente.partita_iva", "righe.0.prezzo_unitario"), one entry per non-null
 * leaf, so a result looks identical to its callers regardless of which
 * extraction strategy produced it.
 *
 * Shared by the deterministic strategies (XML/.p7m parsing, OCR text
 * parsing), which assign one flat confidence to everything they read
 * instead of a per-field model estimate.
 */
export function collectConfidenceFields(
  value: unknown,
  prefix: string,
  confidence: number,
  out: Record<string, number>,
): void {
  if (value === null || value === undefined) {
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      collectConfidenceFields(item, prefix ? `${prefix}.${index}` : String(index), confidence, out);
    });
    return;
  }
  if (typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      collectConfidenceFields(nested, prefix ? `${prefix}.${key}` : key, confidence, out);
    }
    return;
  }
  out[prefix] = confidence;
}

export function buildConfidenceFields(data: unknown, confidence: number): Record<string, number> {
  const out: Record<string, number> = {};
  collectConfidenceFields(data, '', confidence, out);
  return out;
}
