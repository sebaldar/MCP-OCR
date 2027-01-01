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

/** Top-level fields holding a list on at least one page (e.g. invoice line items). */
function findListFields(pages: readonly ExtractionOutputBase[]): Set<string> {
  const fields = new Set<string>();
  for (const page of pages) {
    for (const [key, value] of Object.entries(page)) {
      if (key !== 'warnings' && Array.isArray(value)) {
        fields.add(key);
      }
    }
  }
  return fields;
}

interface PageLists {
  readonly lists: Record<string, unknown[]>;
  readonly confidenceFields: Record<string, number>;
  readonly warnings: string[];
}

/**
 * Appends every page's list items in page order. An item's index on its
 * page is not its index in the merged list, so the indices embedded in
 * `confidence_fields` ("righe.0.ean") and in warnings are shifted too.
 */
function concatenateLists(
  pages: readonly ExtractionOutputBase[],
  listFields: ReadonlySet<string>,
): PageLists {
  const lists: Record<string, unknown[]> = {};
  for (const field of listFields) {
    lists[field] = [];
  }
  const confidenceFields: Record<string, number> = {};
  const warnings: string[] = [];

  for (const page of pages) {
    const offsets = new Map<string, number>();
    const lengths = new Map<string, number>();
    for (const field of listFields) {
      const items = getPath(page, field);
      const target = lists[field]!;
      offsets.set(field, target.length);
      lengths.set(field, Array.isArray(items) ? items.length : 0);
      if (Array.isArray(items)) {
        target.push(...(structuredClone(items) as unknown[]));
      }
    }

    for (const [path, confidence] of Object.entries(page.confidence_fields)) {
      const [field, index, ...rest] = path.split('.');
      if (!listFields.has(field!) || !isSafePath(path)) {
        continue;
      }
      if (index === undefined) {
        // A single confidence for the whole list: keep the most cautious.
        confidenceFields[path] = Math.min(confidenceFields[path] ?? 1, confidence);
        continue;
      }
      // An index the page has no item for would otherwise be attributed to
      // an item of the next page.
      if (/^\d+$/.test(index) && Number(index) < lengths.get(field!)!) {
        const shifted = String(Number(index) + offsets.get(field!)!);
        confidenceFields[[field, shifted, ...rest].join('.')] = confidence;
      }
    }

    for (const warning of page.warnings) {
      warnings.push(
        warning.replace(/^(\w+)\.(\d+)\b/, (match, field: string, index: string) => {
          const offset = offsets.get(field);
          return offset === undefined ? match : `${field}.${String(Number(index) + offset)}`;
        }),
      );
    }
  }

  return { lists, confidenceFields, warnings };
}

interface FieldWinner {
  readonly value: unknown;
  readonly confidence: number;
}

/**
 * Merges the per-page extraction results of a multi-page document into a
 * single result, field by field, per the strategy in docs/SPEC.md
 * ("Strategia di merge multipagina"). List fields are the exception: each
 * page holds different items, so they are appended in page order instead
 * of competing by position. Generic over any schema shaped like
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
    const listFields = findListFields(pageResults);
    const appended = concatenateLists(pageResults, listFields);
    Object.assign(merged, appended.lists);
    const mergedConfidenceFields = appended.confidenceFields;
    const warnings = new Set<string>(appended.warnings);

    const allFields = new Set<string>();
    for (const page of pageResults) {
      for (const field of Object.keys(page.confidence_fields)) {
        if (isSafePath(field) && !listFields.has(field.split('.')[0]!)) {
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
