import { describe, expect, it } from 'vitest';

import { parseDemographicsText, parseInvoiceText } from '../../../src/document/text.parser';
import { OCR_FIELD_CONFIDENCE } from '../../../src/document/text.fields';
import { demographicsOutputSchema } from '../../../src/schemas/demographics.schema';
import { invoiceOutputSchema } from '../../../src/schemas/invoice.schema';

// A plausible LightOnOCR transcription: markdown, reading order preserved,
// no labels the model did not see on the page.
const INVOICE_MARKDOWN = `# FATTURA n. 2026/45 del 01/07/2026

Acme Forniture Industriali S.r.l.
Via Roma 10
00100 Roma (RM)
P.IVA 01234567897
Tel. 06 12345678
Email: info@acmeforniture.example

Spett.le
Mario Rossi
Via Milano 5
20100 Milano (MI)
C.F. RSSMRA80A01H501U
Codice destinatario: ABCDE1

| Codice | Descrizione | Q.tà | U.M. | Prezzo unitario | Importo | IVA |
| --- | --- | --- | --- | --- | --- | --- |
| ART-001 | Vite a testa esagonale M6 | 100,00 | PZ | 1,00 | 100,00 | 22 |

Totale imponibile 100,00
Totale imposta 22,00
Totale documento 122,00
`;

const BUSINESS_CARD_MARKDOWN = `**Studio Legale Bianchi S.r.l.**

Via Giuseppe Garibaldi 42/A
40121 Bologna (BO)

Tel. 051 1234567
Email: segreteria@studiobianchi.example
PEC: studiobianchi@pec.example
P.IVA 01234567897
`;

// Verbatim shape of a real LightOnOCR transcription (captured from the
// live IONOS endpoint): despite being asked for markdown, the model renders
// grids as HTML tables. This is the format the line-item parser has to
// handle in production - a regression here silently empties `righe`.
const IONOS_HTML_TABLE_MARKDOWN = `# FATTURA

**Numero:** 2026/142
**Data:** 15/03/2026
**Divisa:** EUR

---

**CEDENTE / PRESTATORE**

**Bottega Utensili Padana S.r.l.**
Via dei Tigli 27
37121 Verona (VR)
P.IVA 01234567897

---

**CESSIONARIO / COMMITTENTE**

Spett.le
**Mario Rossi**
Via delle Betulle 5
20100 Milano (MI)
C.F. RSSMRA80A01H501U

---

<table>
  <thead>
    <tr>
      <th>Codice</th>
      <th>EAN</th>
      <th>Descrizione</th>
      <th>Q.tà</th>
      <th>U.M.</th>
      <th>Prezzo unitario</th>
      <th>Importo</th>
      <th>IVA</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td>ART-0012</td>
      <td>4006381333931</td>
      <td>Trapano a percussione 750W</td>
      <td>2,00</td>
      <td>PZ</td>
      <td>89,00</td>
      <td>178,00</td>
      <td>22</td>
    </tr>
    <tr>
      <td>ART-0203</td>
      <td></td>
      <td>Valigetta portautensili in ABS</td>
      <td>1,00</td>
      <td>PZ</td>
      <td>34,00</td>
      <td>34,00</td>
      <td>22</td>
    </tr>
  </tbody>
</table>

---

Totale imponibile 284,50
Totale imposta (22%) 62,59
**Totale documento** 347,09`;

describe('parseInvoiceText su trascrizione IONOS reale (tabella HTML)', () => {
  const result = parseInvoiceText(IONOS_HTML_TABLE_MARKDOWN);

  it('reads line items out of an HTML table, not just a markdown one', () => {
    expect(result.righe).toHaveLength(2);
    expect(result.righe[0]).toMatchObject({
      codice: 'ART-0012',
      ean: '4006381333931',
      descrizione: 'Trapano a percussione 750W',
      quantita: 2,
      unita_misura: 'PZ',
      prezzo_unitario: 89,
      prezzo_totale: 178,
      aliquota_iva: 22,
    });
    // An empty cell stays null; it must not shift the other columns.
    expect(result.righe[1]).toMatchObject({ codice: 'ART-0203', ean: null, prezzo_totale: 34 });
    expect(result.warnings).not.toContain('no line items could be recovered from the OCR text');
  });

  it('reads an amount separated from its label by a parenthetical qualifier', () => {
    expect(result.totale_imposta).toBe(62.59);
    expect(result.totale_imponibile).toBe(284.5);
    expect(result.totale_documento).toBe(347.09);
  });

  it('recovers the buyer name from an unlabelled line, ordered by the fiscal code', () => {
    // "**Mario Rossi**" sits on its own line under "Spett.le", with no
    // "Nome:" label anywhere - the common Italian invoice layout.
    expect(result.cessionario.nome).toBe('Mario');
    expect(result.cessionario.cognome).toBe('Rossi');
    expect(result.cessionario.tipo_soggetto).toBe('persona_fisica');
  });

  it('does not mistake the seller company for a person', () => {
    expect(result.cedente.nome).toBeNull();
    expect(result.cedente.cognome).toBeNull();
  });

  it('still separates the parties and reads the header', () => {
    expect(result.numero).toBe('2026/142');
    expect(result.data).toBe('2026-03-15');
    expect(result.cedente.ragione_sociale).toBe('Bottega Utensili Padana S.r.l.');
    expect(result.cedente.partita_iva).toBe('01234567897');
    expect(result.cessionario.codice_fiscale).toBe('RSSMRA80A01H501U');
    expect(result.cessionario.indirizzo.comune).toBe('Milano');
  });
});

describe('parseInvoiceText', () => {
  const result = parseInvoiceText(INVOICE_MARKDOWN);

  it('produces output the invoice schema accepts, exactly like the vision path', () => {
    expect(invoiceOutputSchema.safeParse(result).success).toBe(true);
  });

  it('reads the document header', () => {
    expect(result.tipo_documento).toBe('fattura');
    expect(result.numero).toBe('2026/45');
    expect(result.data).toBe('2026-07-01');
  });

  it('tells cedente and cessionario apart using the Spett.le marker', () => {
    expect(result.cedente.ragione_sociale).toBe('Acme Forniture Industriali S.r.l.');
    expect(result.cedente.partita_iva).toBe('01234567897');
    expect(result.cedente.indirizzo).toMatchObject({
      via: 'Via Roma',
      civico: '10',
      cap: '00100',
      comune: 'Roma',
      provincia: 'RM',
    });

    expect(result.cessionario.codice_fiscale).toBe('RSSMRA80A01H501U');
    expect(result.cessionario.partita_iva).toBeNull();
    expect(result.cessionario.tipo_soggetto).toBe('persona_fisica');
    expect(result.cessionario.indirizzo.comune).toBe('Milano');
    // The cedente's identifiers must not bleed into the cessionario block.
    expect(result.cessionario.ragione_sociale).toBeNull();
  });

  it('reads the line items out of the markdown table', () => {
    expect(result.righe).toHaveLength(1);
    expect(result.righe[0]).toMatchObject({
      numero_linea: 1,
      codice: 'ART-001',
      descrizione: 'Vite a testa esagonale M6',
      quantita: 100,
      unita_misura: 'PZ',
      prezzo_unitario: 1,
      prezzo_totale: 100,
      aliquota_iva: 22,
    });
  });

  it('reads the totals and derives the VAT summary the document does not tabulate', () => {
    expect(result.totale_imponibile).toBe(100);
    expect(result.totale_imposta).toBe(22);
    expect(result.totale_documento).toBe(122);
    expect(result.riepiloghi_iva).toEqual([
      { aliquota_iva: 22, natura_iva: null, imponibile: 100, imposta: 22 },
    ]);
  });

  it('reports a flat OCR confidence, never the certainty the XML path claims', () => {
    expect(result.confidence).toBe(OCR_FIELD_CONFIDENCE);
    expect(result.confidence).toBeLessThan(1);
    expect(result.confidence_fields['cedente.partita_iva']).toBe(OCR_FIELD_CONFIDENCE);
    // Fields that could not be read carry no confidence entry at all.
    expect(result.confidence_fields).not.toHaveProperty('cedente.contatti.pec');
  });

  it('warns instead of guessing when the parties cannot be separated', () => {
    const unlabelled = parseInvoiceText('Fattura n. 5\nAcme S.r.l.\nP.IVA 01234567897');
    expect(unlabelled.warnings).toContain(
      'cedente and cessionario could not be told apart in the OCR text: both were read from the whole document',
    );
  });

  it('warns when no line items could be recovered', () => {
    expect(parseInvoiceText('Fattura n. 5 del 01/07/2026').warnings).toContain(
      'no line items could be recovered from the OCR text',
    );
  });

  it('leaves unreadable fields null rather than inventing them', () => {
    const sparse = parseInvoiceText('Documento illeggibile');
    expect(invoiceOutputSchema.safeParse(sparse).success).toBe(true);
    expect(sparse.numero).toBeNull();
    expect(sparse.data).toBeNull();
    expect(sparse.totale_documento).toBeNull();
    expect(sparse.righe).toEqual([]);
  });
});

describe('parseDemographicsText', () => {
  const result = parseDemographicsText(BUSINESS_CARD_MARKDOWN);

  it('produces output the demographics schema accepts', () => {
    expect(demographicsOutputSchema.safeParse(result).success).toBe(true);
  });

  it('reads identity, address and contacts from an unstructured card', () => {
    expect(result.ragione_sociale).toBe('Studio Legale Bianchi S.r.l.');
    expect(result.partita_iva).toBe('01234567897');
    expect(result.tipo_soggetto).toBe('persona_giuridica');
    expect(result.indirizzo).toMatchObject({
      via: 'Via Giuseppe Garibaldi',
      civico: '42/A',
      cap: '40121',
      comune: 'Bologna',
      provincia: 'BO',
      nazione: 'IT',
    });
    expect(result.contatti.email).toBe('segreteria@studiobianchi.example');
    expect(result.contatti.pec).toBe('studiobianchi@pec.example');
    expect(result.contatti.telefono).toBe('051 1234567');
  });

  it('does not mistake an arbitrary 11-digit run for a P.IVA', () => {
    // 12345678901 fails the checksum, so it must not be reported as one.
    expect(parseDemographicsText('Ordine 12345678901').partita_iva).toBeNull();
  });
});

describe('parseInvoiceText VAT summary origin', () => {
  const LINES =
    '<table><tr><th>Descrizione</th><th>Importo</th><th>IVA</th></tr>' +
    '<tr><td>Vite</td><td>10,00</td><td>22</td></tr></table>';
  const SUMMARY =
    '<table><tr><th>Aliquota</th><th>Imponibile</th><th>Imposta</th></tr>' +
    '<tr><td>22</td><td>10,00</td><td>2,20</td></tr></table>';
  const DERIVED = expect.stringContaining('riepiloghi_iva was computed') as unknown;

  it('warns when the summary is computed from the line items', () => {
    const result = parseInvoiceText(LINES);
    expect(result.riepiloghi_iva).toHaveLength(1);
    expect(result.warnings).toContainEqual(DERIVED);
  });

  it('does not warn when the summary is printed on the page', () => {
    const result = parseInvoiceText(`${LINES}\n${SUMMARY}`);
    expect(result.riepiloghi_iva).toHaveLength(1);
    expect(result.warnings).not.toContainEqual(DERIVED);
  });
});
