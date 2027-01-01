import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { parseDemographicsText } from '../../document/text.parser';
import {
  demographicsOutputSchema,
  type DemographicsOutput,
} from '../../schemas/demographics.schema';
import type { ExtractionService } from '../../services/extraction.service';
import { applyAnagraficaPostProcessing } from './anagrafica.postprocess';
import { registerExtractionTool } from './base.tool';

// Loaded once at module scope: a missing/unreadable prompt file is a
// startup-time configuration error, not a per-request one.
const SYSTEM_PROMPT = readFileSync(join(__dirname, '../../prompts/demographics.system.md'), 'utf8');

const IDENTIFYING_FIELDS = ['partita_iva', 'codice_fiscale', 'ragione_sociale'] as const;

// The specialization glue: applyAnagraficaPostProcessing (shared with
// extract_invoice's cedente/cessionario) cleans up formatting and flags
// (never discards) values that fail checksum/format checks, per
// docs/SPEC.md ("il valore viene mantenuto e il problema segnalato in
// warnings"). ExtractionService and the normalizers/validators it composes
// stay completely unaware that "demographics" exists.
function applyDemographicsPostProcessing(result: DemographicsOutput): DemographicsOutput {
  const { data, warnings } = applyAnagraficaPostProcessing(result);
  return { ...result, ...data, warnings: [...result.warnings, ...warnings] };
}

/**
 * Registers extract_demographics: a specialization of the generic
 * extraction engine (registerExtractionTool + ExtractionService) for
 * Italian business/personal registry data. Adding a future extract_invoice
 * or extract_receipt tool means writing a file shaped like this one, not
 * modifying the engine.
 */
export function registerDemographicsTool(
  server: McpServer,
  extractionService: ExtractionService,
): void {
  registerExtractionTool(server, {
    name: 'extract_demographics',
    description:
      'Extracts structured Italian business/personal registry data (anagrafica) from an image or PDF document: company/person identity, VAT number, fiscal code, address, contacts.',
    outputShape: demographicsOutputSchema.shape,
    outputSchema: demographicsOutputSchema,
    systemPrompt: SYSTEM_PROMPT,
    extractionService,
    identifyingFields: IDENTIFYING_FIELDS,
    postProcess: applyDemographicsPostProcessing,
    parseOcrText: parseDemographicsText,
  });
}
