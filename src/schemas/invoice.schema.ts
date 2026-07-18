import { z } from 'zod';

import { documentInputSchema, extractionOutputBaseSchema } from './base.schema';
import { demographicsDataSchema } from './demographics.schema';

// Cedente/prestatore and cessionario/committente are, shape-wise, the same
// anagrafica already modeled for extract_demographics (ragione sociale,
// P.IVA, codice fiscale, indirizzo, contatti, SDI, tipo soggetto). Reusing
// demographicsDataSchema instead of duplicating it keeps the two tools
// consistent and avoids a second definition to keep in sync.
export const invoicePartySchema = demographicsDataSchema;

export type InvoiceParty = z.infer<typeof invoicePartySchema>;

export const tipoDocumentoSchema = z.enum(['fattura', 'nota_di_credito', 'nota_di_debito']);

export type TipoDocumento = z.infer<typeof tipoDocumentoSchema>;

// aliquota_iva and natura_iva are kept as plain nullable values on purpose,
// same rationale as partita_iva/codice_fiscale in demographics.schema.ts:
// domain validators (src/validators) may flag an implausible value in
// warnings, but must never discard what was actually read from the document.
export const rigaFatturaSchema = z.object({
  numero_linea: z.number().int().nullable(),
  codice: z.string().nullable(),
  ean: z.string().nullable(),
  descrizione: z.string().nullable(),
  quantita: z.number().nullable(),
  unita_misura: z.string().nullable(),
  prezzo_unitario: z.number().nullable(),
  prezzo_totale: z.number().nullable(),
  aliquota_iva: z.number().nullable(),
  natura_iva: z.string().nullable(),
});

export type RigaFattura = z.infer<typeof rigaFatturaSchema>;

export const riepilogoIvaSchema = z.object({
  aliquota_iva: z.number().nullable(),
  natura_iva: z.string().nullable(),
  imponibile: z.number().nullable(),
  imposta: z.number().nullable(),
});

export type RiepilogoIva = z.infer<typeof riepilogoIvaSchema>;

export const invoiceDataSchema = z.object({
  tipo_documento: tipoDocumentoSchema.nullable(),
  numero: z.string().nullable(),
  data: z.string().nullable(),
  valuta: z.string().nullable(),
  cedente: invoicePartySchema,
  cessionario: invoicePartySchema,
  righe: z.array(rigaFatturaSchema),
  riepiloghi_iva: z.array(riepilogoIvaSchema),
  totale_imponibile: z.number().nullable(),
  totale_imposta: z.number().nullable(),
  totale_documento: z.number().nullable(),
});

export type InvoiceData = z.infer<typeof invoiceDataSchema>;

export const invoiceOutputSchema = invoiceDataSchema.merge(extractionOutputBaseSchema);

export type InvoiceOutput = z.infer<typeof invoiceOutputSchema>;

export const invoiceInputSchema = z.object({
  document: documentInputSchema,
});

export type InvoiceInput = z.infer<typeof invoiceInputSchema>;
