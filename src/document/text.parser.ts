import type { DemographicsOutput } from '../schemas/demographics.schema';
import type {
  InvoiceOutput,
  RigaFattura,
  RiepilogoIva,
  TipoDocumento,
} from '../schemas/invoice.schema';
import { buildConfidenceFields } from '../utils/confidence';
import { sanitizeText } from '../utils/sanitize';
import {
  OCR_FIELD_CONFIDENCE,
  findLabelledValue,
  nonEmpty,
  parseAnagraficaText,
  parseItalianDate,
  parseItalianNumber,
  stripMarkdown,
} from './text.fields';

/**
 * Maps an OCR transcription (markdown) to the same output shapes the vision
 * JSON path produces.
 *
 * This exists because a transcription-only OCR model (e.g. LightOnOCR on
 * the IONOS AI Model Hub) returns the page as text and cannot be asked for
 * JSON: the fields have to be recovered here, server-side. The trade-off is
 * explicit and intended - roughly 1/30 of the cost of a frontier vision
 * model, in exchange for a lower recall on fields that the document does
 * not label clearly. Anything not recognized is returned as `null` for an
 * operator to fill in, never guessed.
 *
 * Both functions return a plain object shaped like the tool's output, not
 * yet Zod-validated: the caller validates it with the same
 * `safeParse()` used for the vision path, keeping a single trust boundary.
 */

// Markers that split an invoice into "who issued it" and "who receives it".
// Matched case-insensitively against a whole line.
const CESSIONARIO_MARKERS =
  /^\s*(?:spett(?:\.|abile)?\s*le?|cliente|cessionario|committente|destinatario|intestatario|fatturare\s+a|bill\s+to)\b/i;
const CEDENTE_MARKERS = /^\s*(?:cedente|prestatore|fornitore|mittente|emittente|venditore)\b/i;

const CREDIT_NOTE_PATTERN = /\bnota\s+di\s+credito\b|\bnota\s+credito\b|\bTD04\b/i;
const DEBIT_NOTE_PATTERN = /\bnota\s+di\s+debito\b|\bnota\s+debito\b|\bTD05\b/i;

interface TextSections {
  readonly cedente: string;
  readonly cessionario: string;
}

/**
 * Splits the document into a cedente block and a cessionario block.
 *
 * Preferred path: explicit markers ("Spett.le", "Cliente", "Fornitore").
 * Fallback: the layout convention of every Italian invoice - the issuer's
 * letterhead comes first, the recipient second. When no marker is found at
 * all, both parties are read from the whole text; identical values on both
 * sides are the honest outcome of an unlabelled document, and the merge
 * layer's identifying-field warnings will surface the ambiguity.
 */
function splitParties(text: string): TextSections {
  const lines = text.split('\n');
  const cessionarioIndex = lines.findIndex((line) => CESSIONARIO_MARKERS.test(line));
  if (cessionarioIndex === -1) {
    return { cedente: text, cessionario: text };
  }

  const cedenteIndex = lines.findIndex((line) => CEDENTE_MARKERS.test(line));
  const cedenteLines =
    cedenteIndex !== -1 && cedenteIndex < cessionarioIndex
      ? lines.slice(cedenteIndex, cessionarioIndex)
      : lines.slice(0, cessionarioIndex);

  // The recipient block runs until the line items start (a markdown table
  // or a "Descrizione" header), otherwise to the end of the document.
  const rest = lines.slice(cessionarioIndex);
  const tableIndex = rest.findIndex((line) => /\|/.test(line) || /\bdescrizione\b/i.test(line));
  const cessionarioLines = tableIndex === -1 ? rest : rest.slice(0, tableIndex);

  return {
    cedente: cedenteLines.join('\n'),
    cessionario: cessionarioLines.join('\n'),
  };
}

function findTipoDocumento(text: string): TipoDocumento | null {
  if (CREDIT_NOTE_PATTERN.test(text)) {
    return 'nota_di_credito';
  }
  if (DEBIT_NOTE_PATTERN.test(text)) {
    return 'nota_di_debito';
  }
  if (/\bfattura\b|\bTD0[12679]\b/i.test(text)) {
    return 'fattura';
  }
  return null;
}

function findValuta(text: string): string | null {
  const labelled = findLabelledValue(text, ['divisa', 'valuta', 'currency'], /[A-Z]{3}/i);
  if (labelled !== null) {
    return labelled.toUpperCase();
  }
  if (/€|\beuro\b|\bEUR\b/i.test(text)) {
    return 'EUR';
  }
  return null;
}

const AMOUNT_PATTERN = /-?[\d.\s]{1,15},\d{2}|-?\d+\.\d{2}(?!\d)|-?\d+(?!\S)/;

function findAmount(text: string, labels: readonly string[]): number | null {
  return parseItalianNumber(findLabelledValue(text, labels, AMOUNT_PATTERN));
}

// --- markdown table reading ---------------------------------------------

interface MarkdownTable {
  readonly headers: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

function splitTableRow(line: string): string[] {
  return line
    .replace(/^\s*\|/, '')
    .replace(/\|\s*$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function isSeparatorRow(line: string): boolean {
  return /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/.test(line) && line.includes('-');
}

const HTML_ENTITIES: ReadonlyArray<readonly [RegExp, string]> = [
  [/&nbsp;/gi, ' '],
  [/&amp;/gi, '&'],
  [/&lt;/gi, '<'],
  [/&gt;/gi, '>'],
  [/&quot;/gi, '"'],
  [/&#3\d;/g, "'"],
];

function stripTags(html: string): string {
  const text = HTML_ENTITIES.reduce(
    (acc, [pattern, replacement]) => acc.replace(pattern, replacement),
    html.replace(/<[^>]*>/g, ' '),
  );
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Extracts tables written as HTML.
 *
 * This is what LightOnOCR actually emits for a grid, even when asked for
 * markdown - verified against the live IONOS endpoint - so it is the
 * primary path for line items, not a fallback.
 */
function findHtmlTables(text: string): MarkdownTable[] {
  const tables: MarkdownTable[] = [];
  for (const tableMatch of text.matchAll(/<table[^>]*>([\s\S]*?)<\/table>/gi)) {
    const rows = [...tableMatch[1]!.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((row) =>
      [...row[1]!.matchAll(/<t([hd])[^>]*>([\s\S]*?)<\/t\1>/gi)].map((cellMatch) =>
        stripTags(cellMatch[2]!),
      ),
    );
    const populated = rows.filter((row) => row.length > 0);
    if (populated.length < 2) {
      continue;
    }
    // The header is the row the model marked with <th>; when it marked
    // none, the first row is the conventional header.
    const headerIndex = [...tableMatch[1]!.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].findIndex(
      (row) => /<th[\s>]/i.test(row[1]!),
    );
    const index = headerIndex === -1 ? 0 : headerIndex;
    tables.push({ headers: populated[index]!, rows: populated.filter((_, i) => i !== index) });
  }
  return tables;
}

/**
 * Extracts every markdown pipe table in the transcription, for providers
 * (or prompts) that do produce them.
 */
function findMarkdownTables(text: string): MarkdownTable[] {
  const lines = text.split('\n');
  const tables: MarkdownTable[] = [];
  for (let i = 0; i < lines.length - 1; i += 1) {
    const headerLine = lines[i]!;
    if (!headerLine.includes('|') || !isSeparatorRow(lines[i + 1]!)) {
      continue;
    }
    const headers = splitTableRow(headerLine);
    const rows: string[][] = [];
    let cursor = i + 2;
    while (cursor < lines.length && lines[cursor]!.includes('|')) {
      const cells = splitTableRow(lines[cursor]!);
      if (cells.some((cell) => cell.length > 0)) {
        rows.push(cells);
      }
      cursor += 1;
    }
    tables.push({ headers, rows });
    i = cursor;
  }
  return tables;
}

/**
 * All tables in the transcription, whichever syntax the model chose. HTML
 * comes first because that is what LightOnOCR emits in practice, and a
 * document is not expected to mix the two.
 */
function findTables(text: string): MarkdownTable[] {
  return [...findHtmlTables(text), ...findMarkdownTables(text)];
}

type ColumnKind =
  | 'codice'
  | 'ean'
  | 'descrizione'
  | 'quantita'
  | 'unita_misura'
  | 'prezzo_unitario'
  | 'prezzo_totale'
  | 'aliquota_iva'
  | 'natura_iva';

const COLUMN_PATTERNS: ReadonlyArray<readonly [ColumnKind, RegExp]> = [
  ['ean', /\bean\b|\bgtin\b|barcode|cod\.?\s*a\s*barre/i],
  ['codice', /\bcod(?:ice|\.)?\b|\bart(?:icolo)?\b|\bsku\b|\bref\b/i],
  ['descrizione', /descr|denominaz|articolo|prodotto|voce/i],
  ['quantita', /\bq(?:\.|ta|tà|uantita|uantità)\b|\bqty\b|\bpz\b/i],
  ['unita_misura', /\bu\.?\s*m\.?\b|unit[aà]\s*(?:di\s*)?misura/i],
  ['prezzo_unitario', /prezzo\s*(?:unit|cad)|unitario|\bp\.?\s*u\.?\b|prezzo$/i],
  ['prezzo_totale', /import|totale|\btot\b/i],
  ['aliquota_iva', /\biva\b|aliquot/i],
  ['natura_iva', /natura/i],
];

function classifyColumns(headers: readonly string[]): Map<ColumnKind, number> {
  const mapping = new Map<ColumnKind, number>();
  headers.forEach((header, index) => {
    for (const [kind, pattern] of COLUMN_PATTERNS) {
      if (!mapping.has(kind) && pattern.test(header)) {
        mapping.set(kind, index);
        return;
      }
    }
  });
  return mapping;
}

function cell(
  row: readonly string[],
  mapping: Map<ColumnKind, number>,
  kind: ColumnKind,
): string | null {
  const index = mapping.get(kind);
  return index === undefined ? null : nonEmpty(row[index]);
}

/**
 * Reads the line items from the first table that actually looks like one:
 * a description column plus at least one numeric column. A summary or
 * payment-terms table lacks that combination and is skipped.
 */
function parseRighe(tables: readonly MarkdownTable[]): RigaFattura[] {
  for (const table of tables) {
    const mapping = classifyColumns(table.headers);
    const hasDescription = mapping.has('descrizione');
    const hasNumbers =
      mapping.has('quantita') || mapping.has('prezzo_unitario') || mapping.has('prezzo_totale');
    if (!hasDescription || !hasNumbers) {
      continue;
    }
    const righe = table.rows.map((row, index) => ({
      numero_linea: index + 1,
      codice: cell(row, mapping, 'codice'),
      ean: cell(row, mapping, 'ean'),
      descrizione: cell(row, mapping, 'descrizione'),
      quantita: parseItalianNumber(cell(row, mapping, 'quantita')),
      unita_misura: cell(row, mapping, 'unita_misura'),
      prezzo_unitario: parseItalianNumber(cell(row, mapping, 'prezzo_unitario')),
      prezzo_totale: parseItalianNumber(cell(row, mapping, 'prezzo_totale')),
      aliquota_iva: parseItalianNumber(cell(row, mapping, 'aliquota_iva')),
      natura_iva: cell(row, mapping, 'natura_iva'),
    }));
    // A row where nothing at all could be read is table noise, not a line.
    return righe.filter((riga) => riga.descrizione !== null || riga.prezzo_totale !== null);
  }
  return [];
}

/** Reads the VAT summary table ("riepiloghi IVA") when the document has one. */
function parseRiepiloghi(
  tables: readonly MarkdownTable[],
  righe: readonly RigaFattura[],
): { readonly riepiloghi: RiepilogoIva[]; readonly derived: boolean } {
  for (const table of tables) {
    const mapping = classifyColumns(table.headers);
    const hasImponibile = table.headers.some((header) => /imponibile/i.test(header));
    if (!hasImponibile || !mapping.has('aliquota_iva')) {
      continue;
    }
    const imponibileIndex = table.headers.findIndex((header) => /imponibile/i.test(header));
    const impostaIndex = table.headers.findIndex((header) => /imposta/i.test(header));
    const riepiloghi = table.rows
      .map((row) => ({
        aliquota_iva: parseItalianNumber(cell(row, mapping, 'aliquota_iva')),
        natura_iva: cell(row, mapping, 'natura_iva'),
        imponibile: parseItalianNumber(nonEmpty(row[imponibileIndex])),
        imposta: impostaIndex === -1 ? null : parseItalianNumber(nonEmpty(row[impostaIndex])),
      }))
      .filter((riepilogo) => riepilogo.imponibile !== null);
    return { riepiloghi, derived: false };
  }

  // No summary table: derive one bracket per distinct VAT rate found on the
  // line items, which is what the gestionale needs to post the document.
  const brackets = new Map<number, number>();
  for (const riga of righe) {
    if (riga.aliquota_iva === null || riga.prezzo_totale === null) {
      continue;
    }
    brackets.set(riga.aliquota_iva, (brackets.get(riga.aliquota_iva) ?? 0) + riga.prezzo_totale);
  }
  const riepiloghi = [...brackets.entries()].map(([aliquota_iva, imponibile]) => ({
    aliquota_iva,
    natura_iva: null,
    imponibile: Number(imponibile.toFixed(2)),
    imposta: Number(((imponibile * aliquota_iva) / 100).toFixed(2)),
  }));
  return { riepiloghi, derived: riepiloghi.length > 0 };
}

// --- public entry points -------------------------------------------------

/**
 * Tells the operator that the VAT summary is not printed on the page, and
 * marks the page for dropComputedRiepiloghi below.
 */
export const COMPUTED_RIEPILOGHI_WARNING =
  'riepiloghi_iva was computed from the line items: no VAT summary table was found on this page';

/**
 * A multi-page invoice usually prints its VAT summary on one page only. The
 * summaries computed for the other pages cover line items the printed one
 * already includes, so appending both would count those amounts twice: when
 * any page has a printed summary, the computed ones are dropped. When none
 * does, every computed summary is kept, each covering its own page.
 */
export function dropComputedRiepiloghi(pages: readonly InvoiceOutput[]): InvoiceOutput[] {
  const isComputed = (page: InvoiceOutput): boolean =>
    page.warnings.includes(COMPUTED_RIEPILOGHI_WARNING);

  if (!pages.some((page) => page.riepiloghi_iva.length > 0 && !isComputed(page))) {
    return [...pages];
  }
  return pages.map((page) =>
    isComputed(page)
      ? {
          ...page,
          riepiloghi_iva: [],
          confidence_fields: Object.fromEntries(
            Object.entries(page.confidence_fields).filter(
              ([path]) => path.split('.')[0] !== 'riepiloghi_iva',
            ),
          ),
          warnings: page.warnings.filter((warning) => warning !== COMPUTED_RIEPILOGHI_WARNING),
        }
      : page,
  );
}

export function parseDemographicsText(rawText: string): DemographicsOutput {
  const text = sanitizeText(rawText);
  const data = parseAnagraficaText(text);
  return {
    ...data,
    confidence: OCR_FIELD_CONFIDENCE,
    confidence_fields: buildConfidenceFields(data, OCR_FIELD_CONFIDENCE),
    warnings: [],
  };
}

export function parseInvoiceText(rawText: string): InvoiceOutput {
  const sanitized = sanitizeText(rawText);
  const flat = stripMarkdown(sanitized);
  const warnings: string[] = [];

  const sections = splitParties(sanitized);
  if (sections.cedente === sections.cessionario) {
    warnings.push(
      'cedente and cessionario could not be told apart in the OCR text: both were read from the whole document',
    );
  }

  const tables = findTables(sanitized);
  const righe = parseRighe(tables);
  if (righe.length === 0) {
    warnings.push('no line items could be recovered from the OCR text');
  }
  const { riepiloghi: riepiloghi_iva, derived } = parseRiepiloghi(tables, righe);
  if (derived) {
    warnings.push(COMPUTED_RIEPILOGHI_WARNING);
  }

  const data = {
    tipo_documento: findTipoDocumento(flat),
    numero: findLabelledValue(
      flat,
      [
        '(?:fattura|nota\\s+di\\s+(?:credito|debito))\\s*(?:elettronica\\s*)?n(?:umero|ro|\\.|°|º)?',
        'numero\\s*(?:documento|fattura)?',
        'n(?:\\.|°|º)',
      ],
      /[A-Za-z0-9][A-Za-z0-9/\-_.]{0,29}/,
    ),
    data: parseItalianDate(
      findLabelledValue(
        flat,
        ['data\\s*(?:documento|fattura|emissione)?', 'del'],
        /\d{1,4}[/\-.]\d{1,2}[/\-.]\d{2,4}/,
      ),
    ),
    valuta: findValuta(flat),
    cedente: parseAnagraficaText(sections.cedente),
    cessionario: parseAnagraficaText(sections.cessionario),
    righe,
    riepiloghi_iva,
    totale_imponibile: findAmount(flat, ['totale\\s*imponibile', 'imponibile']),
    totale_imposta: findAmount(flat, ['totale\\s*imposta', 'totale\\s*iva', 'imposta']),
    totale_documento: findAmount(flat, [
      'totale\\s*documento',
      'totale\\s*fattura',
      'totale\\s*a\\s*pagare',
      'importo\\s*totale',
      'totale',
    ]),
  };

  return {
    ...data,
    confidence: OCR_FIELD_CONFIDENCE,
    confidence_fields: buildConfidenceFields(data, OCR_FIELD_CONFIDENCE),
    warnings,
  };
}
