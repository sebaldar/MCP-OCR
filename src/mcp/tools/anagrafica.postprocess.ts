import { normalizeAddress, isValidCap } from '../../normalizers/address';
import { normalizeCompanyName } from '../../normalizers/company';
import { isValidEmailFormat, normalizeEmailAddress } from '../../normalizers/email';
import { normalizePhoneNumber } from '../../normalizers/phone';
import { normalizeVatNumber } from '../../normalizers/vat';
import type { DemographicsData } from '../../schemas/demographics.schema';
import { validateFiscalCode } from '../../validators/fiscalcode.validator';
import { validateCodiceSdi, validateVatNumber } from '../../validators/vat.validator';

export interface AnagraficaPostProcessResult {
  readonly data: DemographicsData;
  readonly warnings: readonly string[];
}

/**
 * Normalizes and domain-validates a single anagrafica record (company/
 * person identity, VAT number, fiscal code, address, contacts). Shared
 * between extract_demographics (the whole record) and extract_invoice
 * (cedente and cessionario, which are the same shape - see
 * invoicePartySchema), so the two tools never drift on how this is done.
 * Per docs/SPEC.md ("VALIDATORI DI DOMINIO"), a failed domain validator
 * never discards the extracted value - it stays in `data`, and the
 * problem is only reported in the returned warnings.
 */
export function applyAnagraficaPostProcessing(data: DemographicsData): AnagraficaPostProcessResult {
  const warnings: string[] = [];

  const ragioneSociale = data.ragione_sociale ? normalizeCompanyName(data.ragione_sociale) : null;

  const partitaIva = data.partita_iva ? normalizeVatNumber(data.partita_iva) : null;
  if (partitaIva && !validateVatNumber(partitaIva)) {
    warnings.push(`partita_iva "${partitaIva}" failed checksum validation`);
  }

  const codiceFiscale = data.codice_fiscale ? data.codice_fiscale.trim().toUpperCase() : null;
  if (codiceFiscale && !validateFiscalCode(codiceFiscale)) {
    warnings.push(`codice_fiscale "${codiceFiscale}" failed checksum validation`);
  }

  const codiceSdi = data.codice_sdi ? data.codice_sdi.trim().toUpperCase() : null;
  if (codiceSdi && !validateCodiceSdi(codiceSdi)) {
    warnings.push(`codice_sdi "${codiceSdi}" has an invalid format`);
  }

  const indirizzo = normalizeAddress(data.indirizzo);
  if (indirizzo.cap && !isValidCap(indirizzo.cap)) {
    warnings.push(`cap "${indirizzo.cap}" has an invalid format`);
  }

  const telefono = data.contatti.telefono ? normalizePhoneNumber(data.contatti.telefono) : null;

  const email = data.contatti.email ? normalizeEmailAddress(data.contatti.email) : null;
  if (email && !isValidEmailFormat(email)) {
    warnings.push(`email "${email}" has an invalid format`);
  }

  const pec = data.contatti.pec ? normalizeEmailAddress(data.contatti.pec) : null;
  if (pec && !isValidEmailFormat(pec)) {
    warnings.push(`pec "${pec}" has an invalid format`);
  }

  return {
    data: {
      ...data,
      ragione_sociale: ragioneSociale,
      partita_iva: partitaIva,
      codice_fiscale: codiceFiscale,
      codice_sdi: codiceSdi,
      indirizzo,
      contatti: { telefono, email, pec },
    },
    warnings,
  };
}
