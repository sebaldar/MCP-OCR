// A local, schema-independent shape: normalizers stay decoupled from any
// specific tool's Zod schema so they remain reusable across future
// extract_* specializations that happen to include an address.
export interface AddressFields {
  readonly via: string | null;
  readonly civico: string | null;
  readonly cap: string | null;
  readonly comune: string | null;
  readonly provincia: string | null;
  readonly nazione: string | null;
}

const CAP_PATTERN = /^\d{5}$/;

function normalizeText(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  const normalized = value.trim().replace(/\s+/g, ' ');
  return normalized.length > 0 ? normalized : null;
}

export function normalizeAddress(indirizzo: AddressFields): AddressFields {
  return {
    via: normalizeText(indirizzo.via),
    civico: normalizeText(indirizzo.civico),
    cap: normalizeText(indirizzo.cap),
    comune: normalizeText(indirizzo.comune),
    provincia: indirizzo.provincia ? indirizzo.provincia.trim().toUpperCase() : null,
    nazione: normalizeText(indirizzo.nazione),
  };
}

export function isValidCap(value: string): boolean {
  return CAP_PATTERN.test(value);
}
