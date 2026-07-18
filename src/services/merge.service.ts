import type { ExtractionOutputBase } from '../schemas/base.schema';

type PlainRecord = Record<string, unknown>;

// `confidence_fields` keys are dotted paths chosen by the vision provider's
// JSON output, not by our own code - a crafted document (or a successful
// prompt-injection attempt) could make the model emit a field name like
// "__proto__.polluted". Without this guard, walking such a path onto a
// plain object would write through the prototype chain and pollute
// Object.prototype for the entire (stateless, multi-tenant) process.
const DANGEROUS_KEY_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

function isSafePath(path: string): boolean {
  return path.split('.').every((segment) => !DANGEROUS_KEY_SEGMENTS.has(segment));
}

function getPath(source: PlainRecord, path: string): unknown {
  return path.split('.').reduce<unknown>((current, key) => {
    if (current !== null && typeof current === 'object' && Object.hasOwn(current, key)) {
      return (current as PlainRecord)[key];
    }
    return undefined;
  }, source);
}

function setPath(target: PlainRecord, path: string, value: unknown): void {
  const keys = path.split('.');
  let cursor = target;
  for (let i = 0; i < keys.length - 1; i += 1) {
    const key = keys[i]!;
    const next = cursor[key];
    if (next === null || typeof next !== 'object' || !Object.hasOwn(cursor, key)) {
      cursor[key] = {};
    }
    cursor = cursor[key] as PlainRecord;
  }
  cursor[keys[keys.length - 1]!] = value;
}

interface FieldWinner {
  readonly value: unknown;
  readonly confidence: number;
}

/**
 * Merges the per-page extraction results of a multi-page document into a
 * single result, field by field, per the strategy in docs/SPEC.md
 * ("Strategia di merge multipagina"). Generic over any schema shaped like
 * ExtractionOutputBase, so it stays reusable for future extract_*
 * specializations: callers opt into the "conflicting identifying field"
 * warning by passing the field names that matter for their schema (for
 * demographics: partita_iva, codice_fiscale, ragione_sociale).
 */
export class MergeService {
  merge<T extends ExtractionOutputBase>(
    pageResults: readonly T[],
    identifyingFields: readonly string[] = [],
  ): T {
    if (pageResults.length === 0) {
      throw new Error('cannot merge an empty list of page results');
    }

    if (pageResults.length === 1) {
      return pageResults[0]!;
    }

    const merged = structuredClone(pageResults[0]) as unknown as PlainRecord;
    const mergedConfidenceFields: Record<string, number> = {};
    const warnings = new Set<string>(pageResults.flatMap((page) => page.warnings));

    const allFields = new Set<string>();
    for (const page of pageResults) {
      for (const field of Object.keys(page.confidence_fields)) {
        if (isSafePath(field)) {
          allFields.add(field);
        }
      }
    }

    for (const field of allFields) {
      let winner: FieldWinner | undefined;

      for (const page of pageResults) {
        const confidence = page.confidence_fields[field];
        if (confidence === undefined) {
          continue; // field was null/absent on this page
        }
        const value = getPath(page, field);
        if (value === null || value === undefined) {
          continue;
        }
        if (!winner || confidence > winner.confidence) {
          winner = { value, confidence };
        }
      }

      if (!winner) {
        continue; // every page had this field null
      }

      setPath(merged, field, winner.value);
      mergedConfidenceFields[field] = winner.confidence;

      if (identifyingFields.includes(field)) {
        const distinctValues = [
          ...new Set(
            pageResults
              .map((page) => getPath(page, field))
              .filter((value): value is string => typeof value === 'string'),
          ),
        ];
        if (distinctValues.length > 1) {
          warnings.add(
            `conflicting values for "${field}" across pages: ${distinctValues.join(', ')}`,
          );
        }
      }
    }

    const winningConfidences = Object.values(mergedConfidenceFields);
    const globalConfidence = winningConfidences.length > 0 ? Math.min(...winningConfidences) : 0;

    merged.confidence_fields = mergedConfidenceFields;
    merged.warnings = Array.from(warnings);
    merged.confidence = globalConfidence;

    return merged as unknown as T;
  }
}
