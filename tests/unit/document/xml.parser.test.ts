import { describe, expect, it } from 'vitest';

import { parseInvoiceXml, XmlParseError } from '../../../src/document/xml.parser';

function xml(body: string): Buffer {
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>\n${body}`, 'utf-8');
}

function expectXmlParseErrorCode(input: Buffer, code: string): void {
  let caught: unknown;
  try {
    parseInvoiceXml(input);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(XmlParseError);
  expect((caught as XmlParseError).code).toBe(code);
}

const HEADER = `
<FatturaElettronicaHeader>
    <DatiTrasmissione><CodiceDestinatario>ABCDE1</CodiceDestinatario></DatiTrasmissione>
    <CedentePrestatore>
      <DatiAnagrafici>
        <IdFiscaleIVA><IdPaese>IT</IdPaese><IdCodice>01234567890</IdCodice></IdFiscaleIVA>
        <CodiceFiscale>01234567890</CodiceFiscale>
        <Anagrafica><Denominazione>Acme Forniture Srl</Denominazione></Anagrafica>
      </DatiAnagrafici>
      <Sede><Indirizzo>Via Roma</Indirizzo><NumeroCivico>10</NumeroCivico><CAP>00100</CAP><Comune>Roma</Comune><Provincia>RM</Provincia><Nazione>IT</Nazione></Sede>
      <IscrizioneREA><Ufficio>RM</Ufficio><NumeroREA>987654</NumeroREA></IscrizioneREA>
      <Contatti><Telefono>0612345678</Telefono><Email>info@acme.example</Email></Contatti>
    </CedentePrestatore>
    <CessionarioCommittente>
      <DatiAnagrafici>
        <CodiceFiscale>RSSMRA80A01H501U</CodiceFiscale>
        <Anagrafica><Nome>Mario</Nome><Cognome>Rossi</Cognome></Anagrafica>
      </DatiAnagrafici>
      <Sede><Indirizzo>Via Milano</Indirizzo><NumeroCivico>5</NumeroCivico><CAP>20100</CAP><Comune>Milano</Comune><Provincia>MI</Provincia><Nazione>IT</Nazione></Sede>
    </CessionarioCommittente>
  </FatturaElettronicaHeader>`;

const BODY = `
<FatturaElettronicaBody>
    <DatiGenerali><DatiGeneraliDocumento><TipoDocumento>TD01</TipoDocumento><Divisa>EUR</Divisa><Data>2026-07-01</Data><Numero>2026/45</Numero><ImportoTotaleDocumento>122.00</ImportoTotaleDocumento></DatiGeneraliDocumento></DatiGenerali>
    <DatiBeniServizi>
      <DettaglioLinee>
        <NumeroLinea>1</NumeroLinea>
        <CodiceArticolo><CodiceTipo>EAN</CodiceTipo><CodiceValore>4006381333931</CodiceValore></CodiceArticolo>
        <CodiceArticolo><CodiceTipo>SUPPLIER</CodiceTipo><CodiceValore>ART-001</CodiceValore></CodiceArticolo>
        <Descrizione>Vite a testa esagonale M6</Descrizione>
        <Quantita>100.00</Quantita><UnitaMisura>PZ</UnitaMisura>
        <PrezzoUnitario>1.00</PrezzoUnitario><PrezzoTotale>100.00</PrezzoTotale><AliquotaIVA>22.00</AliquotaIVA>
      </DettaglioLinee>
      <DatiRiepilogo><AliquotaIVA>22.00</AliquotaIVA><ImponibileImporto>100.00</ImponibileImporto><Imposta>22.00</Imposta></DatiRiepilogo>
    </DatiBeniServizi>
  </FatturaElettronicaBody>`;

function fattura(bodies: string): Buffer {
  return xml(
    `<p:FatturaElettronica xmlns:p="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2" versione="FPR12">${HEADER}${bodies}</p:FatturaElettronica>`,
  );
}

const MINIMAL_FATTURA = fattura(BODY);

describe('parseInvoiceXml', () => {
  it('maps a well-formed FatturaPA document to the invoice output shape', () => {
    const result = parseInvoiceXml(MINIMAL_FATTURA);

    expect(result.tipo_documento).toBe('fattura');
    expect(result.numero).toBe('2026/45');
    expect(result.data).toBe('2026-07-01');
    expect(result.valuta).toBe('EUR');
    expect(result.totale_documento).toBe(122);
    expect(result.cedente.ragione_sociale).toBe('Acme Forniture Srl');
    expect(result.cedente.partita_iva).toBe('01234567890');
    expect(result.cedente.rea).toBe('RM-987654');
    expect(result.cedente.contatti.telefono).toBe('0612345678');
    expect(result.cessionario.nome).toBe('Mario');
    expect(result.cessionario.cognome).toBe('Rossi');
    expect(result.cessionario.codice_sdi).toBe('ABCDE1');
  });

  it('distinguishes the EAN code from other article codes on the same line', () => {
    const result = parseInvoiceXml(MINIMAL_FATTURA);
    expect(result.righe[0]?.ean).toBe('4006381333931');
    expect(result.righe[0]?.codice).toBe('ART-001');
  });

  it('computes VAT totals from the riepiloghi_iva breakdown', () => {
    const result = parseInvoiceXml(MINIMAL_FATTURA);
    expect(result.totale_imponibile).toBe(100);
    expect(result.totale_imposta).toBe(22);
  });

  it('leaves tipo_soggetto null when only Denominazione is present (ambiguous persona_giuridica/ditta_individuale)', () => {
    const result = parseInvoiceXml(MINIMAL_FATTURA);
    expect(result.cedente.tipo_soggetto).toBeNull();
  });

  it('infers persona_fisica when only Nome/Cognome are present', () => {
    const result = parseInvoiceXml(MINIMAL_FATTURA);
    expect(result.cessionario.tipo_soggetto).toBe('persona_fisica');
  });

  it('maps TD04 to nota_di_credito and TD05 to nota_di_debito', () => {
    const creditNote = MINIMAL_FATTURA.toString('utf-8').replace('<TipoDocumento>TD01', '<TipoDocumento>TD04');
    expect(parseInvoiceXml(Buffer.from(creditNote, 'utf-8')).tipo_documento).toBe('nota_di_credito');

    const debitNote = MINIMAL_FATTURA.toString('utf-8').replace('<TipoDocumento>TD01', '<TipoDocumento>TD05');
    expect(parseInvoiceXml(Buffer.from(debitNote, 'utf-8')).tipo_documento).toBe('nota_di_debito');
  });

  it('never invents a value for an unrecognized TipoDocumento code, and adds a warning instead', () => {
    const unknownCode = MINIMAL_FATTURA.toString('utf-8').replace('<TipoDocumento>TD01', '<TipoDocumento>TD99');
    const result = parseInvoiceXml(Buffer.from(unknownCode, 'utf-8'));
    expect(result.tipo_documento).toBeNull();
    expect(result.warnings.some((w) => w.includes('TD99'))).toBe(true);
  });

  it('always reports full confidence, since a well-formed XML read has no visual ambiguity', () => {
    const result = parseInvoiceXml(MINIMAL_FATTURA);
    expect(result.confidence).toBe(1);
    expect(result.confidence_fields['cedente.partita_iva']).toBe(1);
    expect(result.confidence_fields['righe.0.ean']).toBe(1);
  });

  it('strips an Allegati block before parsing and reports it as a warning, never in the output', () => {
    const bodyWithAttachment = BODY.replace(
      '</FatturaElettronicaBody>',
      '<Allegati><NomeAttachment>x.pdf</NomeAttachment><Attachment>QkFTRTY0Q09OVEVOVA==</Attachment></Allegati></FatturaElettronicaBody>',
    );
    const result = parseInvoiceXml(fattura(bodyWithAttachment));

    expect(JSON.stringify(result)).not.toContain('QkFTRTY0Q09OVEVOVA==');
    expect(result.warnings.some((w) => w.includes('allegat'))).toBe(true);
  });

  it('processes only the first document and warns when a file contains more than one FatturaElettronicaBody', () => {
    const result = parseInvoiceXml(fattura(BODY + BODY));
    expect(result.warnings.some((w) => w.includes('2 documenti'))).toBe(true);
  });

  it('rejects a document containing a DOCTYPE declaration', () => {
    const withDoctype = xml('<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><FatturaElettronica/>');
    expectXmlParseErrorCode(withDoctype, 'disallowed_doctype');
  });

  it('rejects malformed (not well-formed) XML', () => {
    const malformed = xml('<FatturaElettronica><Unclosed></FatturaElettronica>');
    expectXmlParseErrorCode(malformed, 'malformed_xml');
  });

  it('rejects a document with no FatturaElettronicaBody', () => {
    const noBody = xml('<FatturaElettronica><FatturaElettronicaHeader/></FatturaElettronica>');
    expectXmlParseErrorCode(noBody, 'missing_required_element');
  });
});
