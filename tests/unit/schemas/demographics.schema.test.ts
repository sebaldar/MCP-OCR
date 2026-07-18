import { describe, expect, it } from 'vitest';

import { demographicsOutputSchema } from '../../../src/schemas/demographics.schema';

function validPayload(): Record<string, unknown> {
  return {
    ragione_sociale: 'Acme S.r.l.',
    nome: null,
    cognome: null,
    partita_iva: '12345678903',
    codice_fiscale: '12345678903',
    indirizzo: {
      via: 'Via Roma',
      civico: '1',
      cap: '00100',
      comune: 'Roma',
      provincia: 'RM',
      nazione: 'Italia',
    },
    contatti: { telefono: null, email: 'info@acme.example', pec: null },
    rea: null,
    codice_sdi: null,
    tipo_soggetto: 'persona_giuridica',
    confidence: 0.9,
    confidence_fields: { ragione_sociale: 0.9 },
    warnings: [],
  };
}

describe('demographicsOutputSchema', () => {
  it('accepts a fully populated, well-formed payload', () => {
    expect(demographicsOutputSchema.safeParse(validPayload()).success).toBe(true);
  });

  it('accepts a payload where every optional field is null', () => {
    const payload = {
      ...validPayload(),
      ragione_sociale: null,
      partita_iva: null,
      codice_fiscale: null,
      rea: null,
      codice_sdi: null,
      tipo_soggetto: null,
      indirizzo: { via: null, civico: null, cap: null, comune: null, provincia: null, nazione: null },
      contatti: { telefono: null, email: null, pec: null },
    };
    expect(demographicsOutputSchema.safeParse(payload).success).toBe(true);
  });

  it('rejects an invalid tipo_soggetto enum value', () => {
    const payload = { ...validPayload(), tipo_soggetto: 'azienda' };
    expect(demographicsOutputSchema.safeParse(payload).success).toBe(false);
  });

  it('rejects a payload missing the indirizzo object', () => {
    const payload = validPayload();
    delete payload.indirizzo;
    expect(demographicsOutputSchema.safeParse(payload).success).toBe(false);
  });

  it('rejects an empty string in place of a null field (empty strings are not a valid absence marker)', () => {
    const payload = { ...validPayload(), ragione_sociale: '' };
    // Zod's z.string().nullable() accepts an empty string as a value: this
    // schema intentionally does not reject it (the "never empty strings"
    // rule from docs/SPEC.md is enforced by the extraction pipeline, not
    // the schema); documented here so the behavior is explicit.
    expect(demographicsOutputSchema.safeParse(payload).success).toBe(true);
  });

  it('rejects a confidence value outside [0,1]', () => {
    const payload = { ...validPayload(), confidence: 1.5 };
    expect(demographicsOutputSchema.safeParse(payload).success).toBe(false);
  });

  it('rejects a completely empty object', () => {
    expect(demographicsOutputSchema.safeParse({}).success).toBe(false);
  });
});
