import { describe, expect, it } from 'vitest';

import { invoiceOutputSchema } from '../../../src/schemas/invoice.schema';

function validParty(): Record<string, unknown> {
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
    contatti: { telefono: null, email: null, pec: null },
    rea: null,
    codice_sdi: null,
    tipo_soggetto: 'persona_giuridica',
  };
}

function validPayload(): Record<string, unknown> {
  return {
    tipo_documento: 'fattura',
    numero: '2026/1',
    data: '2026-01-01',
    valuta: 'EUR',
    cedente: validParty(),
    cessionario: validParty(),
    righe: [
      {
        numero_linea: 1,
        codice: 'ART-001',
        ean: '4006381333931',
        descrizione: 'Vite M6',
        quantita: 10,
        unita_misura: 'PZ',
        prezzo_unitario: 1.5,
        prezzo_totale: 15,
        aliquota_iva: 22,
        natura_iva: null,
      },
    ],
    riepiloghi_iva: [{ aliquota_iva: 22, natura_iva: null, imponibile: 15, imposta: 3.3 }],
    totale_imponibile: 15,
    totale_imposta: 3.3,
    totale_documento: 18.3,
    confidence: 0.9,
    confidence_fields: { numero: 0.9 },
    warnings: [],
  };
}

describe('invoiceOutputSchema', () => {
  it('accepts a fully populated, well-formed payload', () => {
    expect(invoiceOutputSchema.safeParse(validPayload()).success).toBe(true);
  });

  it('accepts a payload with no line items and no VAT summary', () => {
    const payload = { ...validPayload(), righe: [], riepiloghi_iva: [] };
    expect(invoiceOutputSchema.safeParse(payload).success).toBe(true);
  });

  it('accepts a payload where every optional field is null', () => {
    const nullParty = {
      ...validParty(),
      ragione_sociale: null,
      partita_iva: null,
      codice_fiscale: null,
      tipo_soggetto: null,
      indirizzo: { via: null, civico: null, cap: null, comune: null, provincia: null, nazione: null },
    };
    const payload = {
      ...validPayload(),
      tipo_documento: null,
      numero: null,
      data: null,
      valuta: null,
      cedente: nullParty,
      cessionario: nullParty,
      totale_imponibile: null,
      totale_imposta: null,
      totale_documento: null,
    };
    expect(invoiceOutputSchema.safeParse(payload).success).toBe(true);
  });

  it('rejects an invalid tipo_documento enum value', () => {
    const payload = { ...validPayload(), tipo_documento: 'preventivo' };
    expect(invoiceOutputSchema.safeParse(payload).success).toBe(false);
  });

  it('rejects a payload missing cessionario', () => {
    const payload = validPayload();
    delete payload.cessionario;
    expect(invoiceOutputSchema.safeParse(payload).success).toBe(false);
  });

  it('rejects a riga with a non-numeric quantita', () => {
    const payload = validPayload();
    const righe = payload.righe as Array<Record<string, unknown>>;
    righe[0] = { ...righe[0], quantita: 'ten' };
    expect(invoiceOutputSchema.safeParse(payload).success).toBe(false);
  });

  it('rejects a confidence value outside [0,1]', () => {
    const payload = { ...validPayload(), confidence: -0.1 };
    expect(invoiceOutputSchema.safeParse(payload).success).toBe(false);
  });

  it('rejects a completely empty object', () => {
    expect(invoiceOutputSchema.safeParse({}).success).toBe(false);
  });
});
