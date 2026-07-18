// C0 control characters (excluding tab/newline/carriage-return, which are
// legitimate formatting whitespace), DEL, and common invisible Unicode
// characters (zero-width spaces, bidi control marks, BOM). Built from
// numeric code points (rather than a literal regex) so the source file
// never embeds the invisible characters it is meant to strip.
const CONTROL_AND_INVISIBLE_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x00, 0x08],
  [0x0b, 0x0b],
  [0x0c, 0x0c],
  [0x0e, 0x1f],
  [0x7f, 0x7f],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0xfeff, 0xfeff],
];

function buildInvisibleAndControlPattern(): RegExp {
  const body = CONTROL_AND_INVISIBLE_RANGES.map(([start, end]) =>
    start === end
      ? String.fromCharCode(start)
      : `${String.fromCharCode(start)}-${String.fromCharCode(end)}`,
  ).join('');
  return new RegExp(`[${body}]`, 'gu');
}

const INVISIBLE_AND_CONTROL_PATTERN = buildInvisibleAndControlPattern();

/**
 * Generic text sanitization applied before validation, per the pipeline's
 * "Sanitizzazione" stage: trim, Unicode NFC normalization, removal of
 * invisible/control characters, collapsing of repeated horizontal
 * whitespace. Newlines are preserved as structural whitespace.
 */
export function sanitizeText(input: string): string {
  return input
    .trim()
    .normalize('NFC')
    .replace(INVISIBLE_AND_CONTROL_PATTERN, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}
