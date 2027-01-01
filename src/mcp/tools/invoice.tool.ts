import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { dropComputedRiepiloghi, parseInvoiceText } from '../../document/text.parser';
import { parseInvoiceXml } from '../../document/xml.parser';
import {
  invoiceOutputSchema,
  type InvoiceOutput,
  type RigaFattura,
  type RiepilogoIva,
} from '../../schemas/invoice.schema';
import type { ExtractionService } from '../../services/extraction.service';
import { validateEan, validateNaturaIva } from '../../validators/invoice.validator';
import { applyAnagraficaPostProcessing } from './anagrafica.postprocess';
import { registerExtractionTool } from './base.tool';

// Loaded once at module scope: a missing/unreadable prompt file is a
// startup-time configuration error, not a per-request one.
const SYSTEM_PROMPT = readFileSync(join(__dirname, '../../prompts/invoice.system.md'), 'utf8');

const IDENTIFYING_FIELDS = ['numero', 'cedente.partita_iva', 'cessionario.partita_iva'] as const;

function postProcessRiga(riga: RigaFattura, index: number, warnings: string[]): RigaFattura {
  const ean = riga.ean ? riga.ean.trim() : null;
  if (ean && !validateEan(ean)) {
    warnings.push(`righe.${index}.ean "${ean}" failed checksum validation`);
  }

  const naturaIva = riga.natura_iva ? riga.natura_iva.trim().toUpperCase() : null;
  if (naturaIva && !validateNaturaIva(naturaIva)) {
    warnings.push(`righe.${index}.natura_iva "${naturaIva}" is not a recognized code`);
  }

  return { ...riga, ean, natura_iva: naturaIva };
}

function postProcessRiepilogo(
  riepilogo: RiepilogoIva,
  index: number,
  warnings: string[],
): RiepilogoIva {
  const naturaIva = riepilogo.natura_iva ? riepilogo.natura_iva.trim().toUpperCase() : null;
  if (naturaIva && !validateNaturaIva(naturaIva)) {
    warnings.push(`riepiloghi_iva.${index}.natura_iva "${naturaIva}" is not a recognized code`);
  }

  return { ...riepilogo, natura_iva: naturaIva };
}

// The specialization glue, mirroring extract_demographics: cedente and
// cessionario are normalized/validated with the exact same logic used for
// a standalone anagrafica record (see anagrafica.postprocess.ts), and
// their warnings are folded back in with a prefix so the gestionale can
// tell which party a warning refers to. Line items get their own EAN/
// natura IVA domain validation. As always, a failed validator never
// discards the value - only the warning is added.
function applyInvoicePostProcessing(result: InvoiceOutput): InvoiceOutput {
  const warnings = [...result.warnings];

  const cedente = applyAnagraficaPostProcessing(result.cedente);
  warnings.push(...cedente.warnings.map((warning) => `cedente.${warning}`));

  const cessionario = applyAnagraficaPostProcessing(result.cessionario);
  warnings.push(...cessionario.warnings.map((warning) => `cessionario.${warning}`));

  const righe = result.righe.map((riga, index) => postProcessRiga(riga, index, warnings));
  const riepiloghi_iva = result.riepiloghi_iva.map((riepilogo, index) =>
    postProcessRiepilogo(riepilogo, index, warnings),
  );

  return {
    ...result,
    cedente: cedente.data,
    cessionario: cessionario.data,
    righe,
    riepiloghi_iva,
    warnings,
  };
}

/**
 * Registers extract_invoice: a specialization of the generic extraction
 * engine for Italian invoices and credit/debit notes ("fattura", "nota di
 * credito", "nota di debito"). Image/PDF input goes through the vision
 * pipeline like extract_demographics; XML and .p7m input is handled
 * deterministically by parseInvoiceXml via ParserExtractionStrategy - see
 * docs/SPEC.md's extract_structured_data design and ExtractionService's
 * strategy selection.
 */
export function registerInvoiceTool(server: McpServer, extractionService: ExtractionService): void {
  registerExtractionTool(server, {
    name: 'extract_invoice',
    description:
      'Extracts structured data from an Italian invoice or credit/debit note (image, PDF, XML, or signed .p7m XML): seller (cedente) and buyer (cessionario) identity, line items (code, EAN, description, quantity, unit price, VAT rate), and VAT summary.',
    outputShape: invoiceOutputSchema.shape,
    outputSchema: invoiceOutputSchema,
    systemPrompt: SYSTEM_PROMPT,
    extractionService,
    identifyingFields: IDENTIFYING_FIELDS,
    postProcess: applyInvoicePostProcessing,
    reconcilePages: dropComputedRiepiloghi,
    parseStructuredDocument: parseInvoiceXml,
    parseOcrText: parseInvoiceText,
  });
}
