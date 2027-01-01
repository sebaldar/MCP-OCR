import type { DemographicsData } from '../schemas/demographics.schema';
import { fiscalCodeMatchesName, validateFiscalCode } from '../validators/fiscalcode.validator';
import { validateVatNumber } from '../validators/vat.validator';

/**
 * Field-level primitives for reading an OCR transcription (markdown) back
 * into the same shapes the vision/JSON path produces.
 *
 * The contract here is deliberately weaker than the XML parser's: an OCR
 * model transcribes what it sees, it does not label it, so everything below
 * is pattern matching over free text. A field that cannot be recognized
 * with confidence is left `null` rather than guessed - the gestionale shows
 * the gap and an operator types it in. Never widen a pattern to the point
 * where it would rather return a wrong value than nothing.
 */

// One flat confidence for every field recovered this way. There is no
// per-field model estimate to report: the uncertainty lives in the OCR
// transcription, not in the regex that read it back, and pretending
// otherwise would hand the gestionale a precision that does not exist.
// Deliberately below the "trust it" threshold a reviewer would apply to a
// vision-model extraction.
export const OCR_FIELD_CONFIDENCE = 0.5;

const COMPANY_SUFFIX_PATTERN =
  /\b(?:s\.?\s?r\.?\s?l\.?(?:\s?s\.?)?|s\.?\s?p\.?\s?a\.?|s\.?\s?n\.?\s?c\.?|s\.?\s?a\.?\s?s\.?|s\.?\s?c\.?\s?a\.?\s?r\.?\s?l\.?|societa'?\s+cooperativa|coop\.?|ditta|impresa)\b/i;

const STREET_PREFIX_PATTERN =
  /\b(?:via|v\.le|viale|piazza|p\.?zza|corso|c\.so|largo|vicolo|strada|s\.da|località|localita|loc\.|contrada|c\.da|borgo|frazione|fraz\.)\b/i;

const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

// An 11-digit run that is not glued to other digits. Used both for a
// labelled P.IVA and, as a fallback, for a bare number that passes the
// Luhn-style checksum.
const ELEVEN_DIGITS_PATTERN = /(?<!\d)(\d{11})(?!\d)/g;

const PERSONAL_FISCAL_CODE_PATTERN =
  /(?<![A-Z0-9])[A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z](?![A-Z0-9])/g;

/** Strips markdown emphasis/heading/table syntax that would break a match. */
export function stripMarkdown(text: string): string {
  return text
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\*\*|__|\*|`/g, '')
    .replace(/^\s*\|/gm, ' ')
    .replace(/\|\s*$/gm, ' ');
}

export function nonEmpty(value: string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const trimmed = value.trim().replace(/\s+/g, ' ');
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * Reads an Italian-formatted number ("1.234,56", "1 234,56", "1234.56").
 * Ambiguity between the two separators is resolved by position: whichever
 * separator appears last and is followed by exactly two digits is the
 * decimal one.
 */
export function parseItalianNumber(raw: string | null | undefined): number | null {
  const text = nonEmpty(raw);
  if (text === null) {
    return null;
  }
  const cleaned = text.replace(/[^\d,.\-]/g, '');
  if (cleaned.length === 0 || !/\d/.test(cleaned)) {
    return null;
  }
  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');
  let normalized: string;
  if (lastComma > lastDot) {
    normalized = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (lastDot > lastComma) {
    normalized = cleaned.replace(/,/g, '');
  } else {
    normalized = cleaned;
  }
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

/** Normalizes a date to ISO (YYYY-MM-DD); returns null if not recognizable. */
export function parseItalianDate(raw: string | null | undefined): string | null {
  const text = nonEmpty(raw);
  if (text === null) {
    return null;
  }
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) {
    return `${iso[1]!}-${iso[2]!}-${iso[3]!}`;
  }
  const dmy = /(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})/.exec(text);
  if (!dmy) {
    return null;
  }
  const day = dmy[1]!.padStart(2, '0');
  const month = dmy[2]!.padStart(2, '0');
  const rawYear = dmy[3]!;
  const year = rawYear.length === 2 ? `20${rawYear}` : rawYear;
  if (Number(month) < 1 || Number(month) > 12 || Number(day) < 1 || Number(day) > 31) {
    return null;
  }
  return `${year}-${month}-${day}`;
}

/**
 * Finds the value written after one of `labels` on the same line, e.g.
 * "P.IVA: 01234567897" or "Partita IVA 01234567897". `valuePattern`, when
 * given, must match the value itself - this is what keeps a label match
 * from swallowing an unrelated rest-of-line.
 */
export function findLabelledValue(
  text: string,
  labels: readonly string[],
  valuePattern?: RegExp,
): string | null {
  for (const label of labels) {
    const value = valuePattern ? valuePattern.source : '(.+?)$';
    // A short parenthetical between label and value is a qualifier, not a
    // different field: "Totale imposta (22%) 62,59", "P.IVA (VAT) IT...".
    // Bounded to 12 characters so it cannot swallow a neighbouring column.
    const qualifier = '(?:\\s*\\([^)]{0,12}\\))?';
    const pattern = new RegExp(
      `${label}${qualifier}\\s*[:.\\-–]?\\s*${valuePattern ? `(${value})` : value}`,
      'im',
    );
    const match = pattern.exec(text);
    const captured = nonEmpty(match?.[1]);
    if (captured !== null) {
      return captured;
    }
  }
  return null;
}

export function findVatNumber(text: string): string | null {
  const labelled = findLabelledValue(
    text,
    ['partita\\s*i\\.?v\\.?a\\.?', 'p\\.?\\s?iva', 'p\\.?i\\.?', 'vat(?:\\s*number)?'],
    /(?:IT)?\s*\d{11}/,
  );
  const fromLabel = labelled ? labelled.replace(/\D/g, '') : null;
  if (fromLabel !== null && fromLabel.length === 11) {
    return fromLabel;
  }
  // No usable label: accept a bare 11-digit run only if it checksums, which
  // makes a false positive on a phone number or an order number unlikely.
  for (const match of text.matchAll(ELEVEN_DIGITS_PATTERN)) {
    const candidate = match[1]!;
    if (validateVatNumber(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function findFiscalCode(text: string, fallbackVat: string | null): string | null {
  for (const match of text.toUpperCase().matchAll(PERSONAL_FISCAL_CODE_PATTERN)) {
    const candidate = match[0];
    if (validateFiscalCode(candidate)) {
      return candidate;
    }
  }
  const labelled = findLabelledValue(
    text,
    ['codice\\s*fiscale', 'cod\\.?\\s*fisc\\.?', 'c\\.?\\s?f\\.?'],
    /[A-Z0-9]{11,16}/i,
  );
  const normalized = labelled ? labelled.toUpperCase().replace(/[^A-Z0-9]/g, '') : null;
  if (normalized !== null && (normalized.length === 16 || normalized.length === 11)) {
    return normalized;
  }
  // A company's codice fiscale is very often its P.IVA; only claim that
  // when the document itself gave us no separate fiscal code.
  return fallbackVat;
}

export function findCodiceSdi(text: string): string | null {
  const labelled = findLabelledValue(
    text,
    ['codice\\s*destinatario', 'codice\\s*s\\.?d\\.?i\\.?', 'cod\\.?\\s*dest\\.?', 'sdi'],
    /[A-Z0-9]{6,7}/i,
  );
  return labelled ? labelled.toUpperCase() : null;
}

export function findRea(text: string): string | null {
  const labelled = findLabelledValue(
    text,
    ['r\\.?e\\.?a\\.?(?:\\s*n\\.?)?'],
    /[A-Z]{2}\s*-?\s*\d+/i,
  );
  return labelled ? labelled.toUpperCase().replace(/\s*-?\s*/, '-') : null;
}

export function findEmails(text: string): { email: string | null; pec: string | null } {
  const found = [...text.matchAll(EMAIL_PATTERN)].map((match) => match[0].toLowerCase());
  if (found.length === 0) {
    return { email: null, pec: null };
  }
  const labelledPec = findLabelledValue(
    text,
    ['pec', 'posta\\s*elettronica\\s*certificata'],
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
  );
  const pec =
    (labelledPec ? labelledPec.toLowerCase() : null) ??
    found.find((address) => /(?:^|[.@])pec\.|@pec|legalmail|pec\./.test(address)) ??
    null;
  const email = found.find((address) => address !== pec) ?? null;
  return { email, pec };
}

export function findPhone(text: string): string | null {
  return findLabelledValue(
    text,
    ['tel(?:efono)?\\.?', 'telef\\.?', 'phone', 'cell(?:ulare)?\\.?'],
    /\+?[\d\s./-]{6,20}/,
  );
}

export interface ParsedAddress {
  via: string | null;
  civico: string | null;
  cap: string | null;
  comune: string | null;
  provincia: string | null;
  nazione: string | null;
}

/**
 * Reads an Italian postal address. CAP/comune/provincia are recovered from
 * the canonical "00100 Roma (RM)" shape; the street line is matched by its
 * prefix ("Via", "Piazza", ...) and split into name + civico.
 */
export function parseAddress(text: string): ParsedAddress {
  const address: ParsedAddress = {
    via: null,
    civico: null,
    cap: null,
    comune: null,
    provincia: null,
    nazione: null,
  };

  const capLine =
    /(?<!\d)(\d{5})(?!\d)[\s,\-–]*([A-Za-zÀ-ÿ'’.\s]{2,40}?)\s*(?:\(\s*([A-Za-z]{2})\s*\)|\b([A-Z]{2})\b)?\s*(?:$|[,\n])/m.exec(
      text,
    );
  if (capLine) {
    address.cap = capLine[1]!;
    address.comune = nonEmpty(capLine[2]);
    const provincia = capLine[3] ?? capLine[4] ?? null;
    address.provincia = provincia ? provincia.toUpperCase() : null;
  }

  const streetLine = new RegExp(`(${STREET_PREFIX_PATTERN.source}[^,\\n|]{2,60})`, 'i').exec(text);
  if (streetLine) {
    const full = nonEmpty(streetLine[1]);
    if (full !== null) {
      // Trailing house number, with the usual Italian variants ("10", "10/A",
      // "10 bis", "snc").
      const civico = /[\s,]+(\d+\s*(?:[/\-]\s*[A-Za-z0-9]+)?(?:\s*bis|\s*ter)?|snc)\s*$/i.exec(
        full,
      );
      if (civico) {
        address.via = nonEmpty(full.slice(0, civico.index));
        address.civico = nonEmpty(civico[1]);
      } else {
        address.via = full;
      }
    }
  }

  const nazione = findLabelledValue(text, ['nazione', 'paese', 'country'], /[A-Za-z]{2,20}/);
  if (nazione !== null) {
    address.nazione = nazione.length === 2 ? nazione.toUpperCase() : nazione;
  } else if (address.cap !== null || address.provincia !== null) {
    // An Italian CAP + provincia pair is the document telling us the
    // country, even when it is never written out.
    address.nazione = 'IT';
  }

  return address;
}

export function findCompanyName(text: string): string | null {
  for (const line of text.split('\n')) {
    const cleaned = nonEmpty(line);
    if (cleaned === null || cleaned.length > 90) {
      continue;
    }
    if (COMPANY_SUFFIX_PATTERN.test(cleaned) && !STREET_PREFIX_PATTERN.test(cleaned)) {
      // Drop a leading label ("Fornitore:", "Spett.le") if present.
      return nonEmpty(cleaned.replace(/^[^:]{0,30}:\s*/, '').replace(/^spett\.?le\s*/i, ''));
    }
  }
  return null;
}

export interface PersonName {
  nome: string | null;
  cognome: string | null;
}

const NO_NAME: PersonName = { nome: null, cognome: null };

// Words that make a line a label, a courtesy formula or a data field rather
// than somebody's name.
const NON_NAME_LINE_PATTERN =
  /\b(?:spett|egr|gentile|cliente|fornitore|cedente|cessionario|committente|destinatario|prestatore|mittente|emittente|fattura|nota|codice|partita|iva|c\.?f\.?|cod|tel|telefono|fax|email|mail|pec|indirizzo|sede|dati|anagrafic|totale|imponibile|imposta|documento|numero|data|divisa|valuta|pagamento|scadenza|banca|iban)\b/i;

// A single name token: "Mario", "D'Angelo", "ROSSI". Two tokens only -
// three or more cannot be split into nome/cognome without guessing which
// half is which.
const NAME_TOKEN_PATTERN = /^(?:[A-ZÀ-Ý][a-zà-ÿ'’]+|[A-ZÀ-Ý]{2,})$/;

function splitNameTokens(candidate: string): PersonName | null {
  const parts = candidate.split(/\s+/).filter((part) => part.length > 1);
  if (parts.length !== 2 || !parts.every((part) => NAME_TOKEN_PATTERN.test(part))) {
    return null;
  }
  return { nome: parts[0]!, cognome: parts[1]! };
}

/**
 * Orders a two-token candidate into nome/cognome using the fiscal code,
 * which encodes both. This removes the only real guess in the heuristic:
 * "Mario Rossi" and "Rossi Mario" are both written on Italian documents,
 * and the CF says which is which. A candidate matching in neither order is
 * rejected - it was probably not a name at all.
 */
function orderByFiscalCode(candidate: PersonName, fiscalCode: string): PersonName | null {
  const { nome, cognome } = candidate;
  if (nome === null || cognome === null) {
    return null;
  }
  if (fiscalCodeMatchesName(fiscalCode, nome, cognome)) {
    return { nome, cognome };
  }
  if (fiscalCodeMatchesName(fiscalCode, cognome, nome)) {
    return { nome: cognome, cognome: nome };
  }
  return null;
}

/**
 * Recovers a natural person's name from OCR text.
 *
 * Two paths, both deliberately conservative:
 *
 * 1. An explicit label ("Intestatario:", "Sig. ...") - always tried.
 * 2. An unlabelled line, which Italian documents use constantly ("Spett.le"
 *    followed by the name on its own line). This path is enabled *only*
 *    when the block carries a 16-character personal fiscal code, and the
 *    candidate must be consistent with it. Without that anchor a bare
 *    "Bottega Utensili" would read as a nome/cognome pair, so the rule
 *    stays off rather than risk inventing a person.
 */
export function findPersonName(text: string, personalFiscalCode: string | null): PersonName {
  const labelled = nonEmpty(
    findLabelledValue(
      text,
      ['nome\\s*e\\s*cognome', 'intestatario', 'cliente', 'sig\\.?r?a?\\.?'],
      /[A-Za-zÀ-ÿ\s'’]{4,60}/,
    ),
  );
  const labelledName = labelled === null ? null : splitNameTokens(labelled);
  if (labelledName !== null) {
    // With a fiscal code available, use it to fix the order; without one,
    // fall back to the written order (nome first).
    return personalFiscalCode === null
      ? labelledName
      : (orderByFiscalCode(labelledName, personalFiscalCode) ?? labelledName);
  }

  if (personalFiscalCode === null) {
    return NO_NAME;
  }

  for (const line of text.split('\n')) {
    const cleaned = nonEmpty(line);
    if (
      cleaned === null ||
      cleaned.length > 60 ||
      NON_NAME_LINE_PATTERN.test(cleaned) ||
      STREET_PREFIX_PATTERN.test(cleaned) ||
      COMPANY_SUFFIX_PATTERN.test(cleaned) ||
      /[\d@]/.test(cleaned)
    ) {
      continue;
    }
    const candidate = splitNameTokens(cleaned);
    const ordered = candidate === null ? null : orderByFiscalCode(candidate, personalFiscalCode);
    if (ordered !== null) {
      return ordered;
    }
  }
  return NO_NAME;
}

/**
 * Assembles a full anagrafica record from a block of OCR text. Shared by
 * extract_demographics (the whole document) and extract_invoice (the
 * cedente and cessionario blocks), so the two tools read an address or a
 * P.IVA the same way.
 */
export function parseAnagraficaText(block: string): DemographicsData {
  const text = stripMarkdown(block);
  const partita_iva = findVatNumber(text);
  const codice_fiscale = findFiscalCode(text, partita_iva);
  const ragione_sociale = findCompanyName(text);
  const isPersonalFiscalCode = codice_fiscale !== null && codice_fiscale.length === 16;
  const { nome, cognome } =
    ragione_sociale === null
      ? findPersonName(text, isPersonalFiscalCode ? codice_fiscale : null)
      : NO_NAME;
  const { email, pec } = findEmails(text);

  const tipo_soggetto =
    ragione_sociale !== null
      ? 'persona_giuridica'
      : isPersonalFiscalCode && partita_iva === null
        ? 'persona_fisica'
        : isPersonalFiscalCode && partita_iva !== null
          ? 'ditta_individuale'
          : null;

  return {
    ragione_sociale,
    nome,
    cognome,
    partita_iva,
    codice_fiscale,
    indirizzo: parseAddress(text),
    contatti: { telefono: findPhone(text), email, pec },
    rea: findRea(text),
    codice_sdi: findCodiceSdi(text),
    tipo_soggetto,
  };
}
