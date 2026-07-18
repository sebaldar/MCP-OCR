import { z } from 'zod';

import { documentInputSchema, extractionOutputBaseSchema } from './base.schema';

export const tipoSoggettoSchema = z.enum([
  'persona_fisica',
  'persona_giuridica',
  'ditta_individuale',
]);

export type TipoSoggetto = z.infer<typeof tipoSoggettoSchema>;

export const indirizzoSchema = z.object({
  via: z.string().nullable(),
  civico: z.string().nullable(),
  cap: z.string().nullable(),
  comune: z.string().nullable(),
  provincia: z.string().nullable(),
  nazione: z.string().nullable(),
});

export const contattiSchema = z.object({
  telefono: z.string().nullable(),
  email: z.string().nullable(),
  pec: z.string().nullable(),
});

// partita_iva, codice_fiscale, codice_sdi, email and pec are kept as plain
// nullable strings here on purpose: their format/checksum is checked by
// dedicated domain validators (src/validators) that never reject the
// extracted value, only annotate it in `warnings`. Rejecting them at the
// Zod stage would contradict that requirement.
export const demographicsDataSchema = z.object({
  ragione_sociale: z.string().nullable(),
  nome: z.string().nullable(),
  cognome: z.string().nullable(),
  partita_iva: z.string().nullable(),
  codice_fiscale: z.string().nullable(),
  indirizzo: indirizzoSchema,
  contatti: contattiSchema,
  rea: z.string().nullable(),
  codice_sdi: z.string().nullable(),
  tipo_soggetto: tipoSoggettoSchema.nullable(),
});

export type DemographicsData = z.infer<typeof demographicsDataSchema>;

export const demographicsOutputSchema = demographicsDataSchema.merge(extractionOutputBaseSchema);

export type DemographicsOutput = z.infer<typeof demographicsOutputSchema>;

export const demographicsInputSchema = z.object({
  document: documentInputSchema,
});

export type DemographicsInput = z.infer<typeof demographicsInputSchema>;
