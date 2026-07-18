import { XMLParser, XMLValidator } from 'fast-xml-parser';

import type {
  InvoiceData,
  InvoiceOutput,
  InvoiceParty,
  RigaFattura,
  RiepilogoIva,
  TipoDocumento,
} from '../schemas/invoice.schema';
import { sanitizeText } from '../utils/sanitize';

export type XmlParseErrorCode = 'disallowed_doctype' | 'malformed_xml' | 'missing_required_element';

export class XmlParseError extends Error {
  readonly code: XmlParseErrorCode;

  constructor(code: XmlParseErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'XmlParseError';
    this.code = code;
  }
}

// fast-xml-parser never resolves external entities or fetches DTDs - it has
// no such capability at all, so it is not vulnerable to classic XXE by
// design. The DOCTYPE rejection below is defense in depth: it turns "the
// library happens to ignore it" into an explicit, tested rejection, and
// also rules out entity-expansion tricks before any parsing is attempted.
const DOCTYPE_PATTERN = /<!DOCTYPE/i;

// FatturaPA <Allegati> elements carry a base64-encoded attachment and have
// no nested XML structure (plain text content only), so a non-greedy match
// from open to close tag is safe for this specific, well-known format.
// Stripped on the raw string before parsing, so the (potentially large)
// attachment payload is never turned into an in-memory JS value and never
// reaches the mapped output.
const ALLEGATI_PATTERN = /<(?:[\w.-]+:)?Allegati\b[^>]*(?:\/>|>[\s\S]*?<\/(?:[\w.-]+:)?Allegati>)/g;

// Tags that can legitimately repeat in a FatturaPA document but that
// fast-xml-parser otherwise represents as a single object when there is
// only one occurrence. Forcing them to always be an array keeps the mapping
// code below uniform.
const ARRAY_TAGS = new Set(['FatturaElettronicaBody', 'DettaglioLinee', 'DatiRiepilogo', 'CodiceArticolo']);

const CREDIT_NOTE_CODES = new Set(['TD04']);
const DEBIT_NOTE_CODES = new Set(['TD05']);
const INVOICE_CODES = new Set([
  'TD01',
  'TD02',
  'TD03',
  'TD06',
  'TD16',
  'TD17',
  'TD18',
  'TD19',
  'TD20',
  'TD21',
  'TD22',
  'TD23',
  'TD24',
  'TD25',
  'TD26',
  'TD27',
  'TD28',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function get(node: unknown, key: string): unknown {
  return isRecord(node) ? node[key] : undefined;
}

function getPath(node: unknown, path: readonly string[]): unknown {
  return path.reduce<unknown>((acc, key) => get(acc, key), node);
}

function toArray(node: unknown): unknown[] {
  if (node === undefined || node === null) {
    return [];
  }
  return Array.isArray(node) ? node : [node];
}

function text(node: unknown): string | null {
  if (typeof node !== 'string') {
    return null;
  }
  const sanitized = sanitizeText(node);
  return sanitized.length > 0 ? sanitized : null;
}

function num(node: unknown): number | null {
  const raw = text(node);
  if (raw === null) {
    return null;
  }
  const parsed = Number(raw.replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
}

function toInt(node: unknown): number | null {
  const parsed = num(node);
  return parsed === null ? null : Math.trunc(parsed);
}

function sumOrNull(values: ReadonlyArray<number | null>): number | null {
  if (values.length === 0) {
    return null;
  }
  let total = 0;
  for (const value of values) {
    if (value === null) {
      return null;
    }
    total += value;
  }
  return total;
}

function mapCodiceArticolo(nodes: readonly unknown[]): { codice: string | null; ean: string | null } {
  let codice: string | null = null;
  let ean: string | null = null;
  for (const node of nodes) {
    const tipo = text(get(node, 'CodiceTipo'));
    const valore = text(get(node, 'CodiceValore'));
    if (valore === null) {
      continue;
    }
    if (tipo === 'EAN' && ean === null) {
      ean = valore;
    } else if (codice === null) {
      codice = valore;
    }
  }
  return { codice, ean };
}

function mapRiga(node: unknown): RigaFattura {
  const { codice, ean } = mapCodiceArticolo(toArray(get(node, 'CodiceArticolo')));
  return {
    numero_linea: toInt(get(node, 'NumeroLinea')),
    codice,
    ean,
    descrizione: text(get(node, 'Descrizione')),
    quantita: num(get(node, 'Quantita')),
    unita_misura: text(get(node, 'UnitaMisura')),
    prezzo_unitario: num(get(node, 'PrezzoUnitario')),
    prezzo_totale: num(get(node, 'PrezzoTotale')),
    aliquota_iva: num(get(node, 'AliquotaIVA')),
    natura_iva: text(get(node, 'Natura')),
  };
}

function mapRiepilogo(node: unknown): RiepilogoIva {
  return {
    aliquota_iva: num(get(node, 'AliquotaIVA')),
    natura_iva: text(get(node, 'Natura')),
    imponibile: num(get(node, 'ImponibileImporto')),
    imposta: num(get(node, 'Imposta')),
  };
}

function joinRea(ufficio: string | null, numeroRea: string | null): string | null {
  if (ufficio !== null && numeroRea !== null) {
    return `${ufficio}-${numeroRea}`;
  }
  return numeroRea ?? ufficio;
}

function mapParty(node: unknown, codiceSdi: string | null): InvoiceParty {
  const datiAnagrafici = get(node, 'DatiAnagrafici');
  const anagrafica = get(datiAnagrafici, 'Anagrafica');
  const sede = get(node, 'Sede');
  const contatti = get(node, 'Contatti');
  const rea = get(node, 'IscrizioneREA');

  const denominazione = text(get(anagrafica, 'Denominazione'));
  const nome = text(get(anagrafica, 'Nome'));
  const cognome = text(get(anagrafica, 'Cognome'));

  return {
    ragione_sociale: denominazione,
    nome,
    cognome,
    partita_iva: text(getPath(datiAnagrafici, ['IdFiscaleIVA', 'IdCodice'])),
    codice_fiscale: text(get(datiAnagrafici, 'CodiceFiscale')),
    indirizzo: {
      via: text(get(sede, 'Indirizzo')),
      civico: text(get(sede, 'NumeroCivico')),
      cap: text(get(sede, 'CAP')),
      comune: text(get(sede, 'Comune')),
      provincia: text(get(sede, 'Provincia')),
      nazione: text(get(sede, 'Nazione')),
    },
    contatti: {
      telefono: text(get(contatti, 'Telefono')),
      email: text(get(contatti, 'Email')),
      // FatturaPA has no PEC field for either party in this block: the PEC
      // channel, if any, is part of the SDI transmission data, not the
      // party's own registry data.
      pec: null,
    },
    rea: joinRea(text(get(rea, 'Ufficio')), text(get(rea, 'NumeroREA'))),
    codice_sdi: codiceSdi,
    // FatturaPA cannot structurally distinguish persona_giuridica from
    // ditta_individuale: both use the same Denominazione field. Only
    // persona_fisica (Nome + Cognome, no Denominazione) is unambiguous -
    // everything else is left null rather than guessed, same "never invent
    // a value" rule applied to extract_demographics.
    tipo_soggetto: denominazione !== null ? null : nome !== null || cognome !== null ? 'persona_fisica' : null,
  };
}

function mapTipoDocumento(code: string | null, warnings: string[]): TipoDocumento | null {
  if (code === null) {
    return null;
  }
  if (CREDIT_NOTE_CODES.has(code)) {
    return 'nota_di_credito';
  }
  if (DEBIT_NOTE_CODES.has(code)) {
    return 'nota_di_debito';
  }
  if (INVOICE_CODES.has(code)) {
    return 'fattura';
  }
  warnings.push(`TipoDocumento non riconosciuto: ${code}`);
  return null;
}

// Builds the same dotted-path confidence map the vision prompt produces
// (e.g. "cedente.partita_iva", "righe.0.prezzo_unitario"), one entry per
// non-null leaf, so extract_invoice looks identical to its callers
// regardless of which extraction strategy produced the result.
function collectConfidenceFields(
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

/**
 * Deterministically maps a FatturaPA (fattura/nota di credito/nota di
 * debito) XML document to the same output shape produced by the vision
 * extraction path. Unlike OCR, a well-formed XML read is exact, so
 * `confidence` is always 1 - there is no visual ambiguity to express.
 *
 * The returned value is a plain object shaped like `InvoiceOutput`, not yet
 * Zod-validated: the caller (the parser extraction strategy) validates it
 * with the same `invoiceOutputSchema.safeParse()` used for the vision path,
 * keeping a single trust boundary for both strategies.
 */
export function parseInvoiceXml(xml: Buffer): InvoiceOutput {
  // FatturaPA mandates UTF-8 encoding, so decoding as UTF-8 unconditionally
  // is correct for every conformant document.
  const raw = xml.toString('utf-8');

  if (DOCTYPE_PATTERN.test(raw)) {
    throw new XmlParseError(
      'disallowed_doctype',
      'XML documents with a DOCTYPE declaration are not supported',
    );
  }

  const attachmentMatches = raw.match(ALLEGATI_PATTERN);
  const strippedXml = raw.replace(ALLEGATI_PATTERN, '');

  const validation = XMLValidator.validate(strippedXml);
  if (validation !== true) {
    throw new XmlParseError('malformed_xml', 'document is not well-formed XML');
  }

  const parser = new XMLParser({
    ignoreAttributes: true,
    removeNSPrefix: true,
    parseTagValue: false,
    trimValues: true,
    isArray: (tagName) => ARRAY_TAGS.has(tagName),
  });

  const root: unknown = parser.parse(strippedXml);
  const fattura = get(root, 'FatturaElettronica');
  const bodies = toArray(get(fattura, 'FatturaElettronicaBody'));
  const firstBody = bodies[0];
  if (firstBody === undefined) {
    throw new XmlParseError('missing_required_element', 'FatturaElettronicaBody element not found');
  }

  const header = get(fattura, 'FatturaElettronicaHeader');
  const warnings: string[] = [];

  if (bodies.length > 1) {
    warnings.push(`il file contiene ${bodies.length} documenti; elaborato solo il primo`);
  }
  if (attachmentMatches !== null && attachmentMatches.length > 0) {
    warnings.push(
      `${attachmentMatches.length} allegato/i presente/i nel documento, scartato/i e non elaborato/i`,
    );
  }

  const codiceSdi = text(getPath(header, ['DatiTrasmissione', 'CodiceDestinatario']));
  const cedente = mapParty(get(header, 'CedentePrestatore'), null);
  const cessionario = mapParty(get(header, 'CessionarioCommittente'), codiceSdi);

  const datiGenerali = getPath(firstBody, ['DatiGenerali', 'DatiGeneraliDocumento']);
  const tipo_documento = mapTipoDocumento(text(get(datiGenerali, 'TipoDocumento')), warnings);

  const datiBeniServizi = get(firstBody, 'DatiBeniServizi');
  const righe = toArray(get(datiBeniServizi, 'DettaglioLinee')).map(mapRiga);
  const riepiloghi_iva = toArray(get(datiBeniServizi, 'DatiRiepilogo')).map(mapRiepilogo);

  const data: InvoiceData = {
    tipo_documento,
    numero: text(get(datiGenerali, 'Numero')),
    data: text(get(datiGenerali, 'Data')),
    valuta: text(get(datiGenerali, 'Divisa')),
    cedente,
    cessionario,
    righe,
    riepiloghi_iva,
    totale_imponibile: sumOrNull(riepiloghi_iva.map((r) => r.imponibile)),
    totale_imposta: sumOrNull(riepiloghi_iva.map((r) => r.imposta)),
    totale_documento: num(get(datiGenerali, 'ImportoTotaleDocumento')),
  };

  const confidence_fields: Record<string, number> = {};
  collectConfidenceFields(data, '', 1, confidence_fields);

  return {
    ...data,
    confidence: 1,
    confidence_fields,
    warnings,
  };
}
