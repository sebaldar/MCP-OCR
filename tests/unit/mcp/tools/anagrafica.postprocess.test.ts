import { describe, expect, it } from 'vitest';

import { applyAnagraficaPostProcessing } from '../../../../src/mcp/tools/anagrafica.postprocess';
import type { DemographicsData } from '../../../../src/schemas/demographics.schema';

function emptyParty(): DemographicsData {
  return {
    ragione_sociale: null,
    nome: null,
    cognome: null,
    partita_iva: null,
    codice_fiscale: null,
    indirizzo: { via: null, civico: null, cap: null, comune: null, provincia: null, nazione: null },
    contatti: { telefono: null, email: null, pec: null },
    rea: null,
    codice_sdi: null,
    tipo_soggetto: null,
  };
}

describe('applyAnagraficaPostProcessing', () => {
  it('normalizes every field and reports no warnings when everything is valid', () => {
    const { data, warnings } = applyAnagraficaPostProcessing({
      ...emptyParty(),
      ragione_sociale: '  Acme   S.r.l.  ',
      partita_iva: ' it 123.456-789 03 ',
      codice_fiscale: '12345678903',
      codice_sdi: 'abc1234',
      indirizzo: { via: '  Via Roma  ', civico: '1', cap: '00100', comune: 'Roma', provincia: 'rm', nazione: 'IT' },
      contatti: { telefono: ' +39 02 1234 5678 ', email: '  Info@Acme.example ', pec: 'pec@acme.example' },
    });

    expect(data.ragione_sociale).toBe('Acme S.r.l.');
    expect(data.partita_iva).toBe('12345678903');
    expect(data.codice_sdi).toBe('ABC1234');
    expect(data.indirizzo.provincia).toBe('RM');
    expect(data.contatti.telefono).toBe('+390212345678');
    expect(data.contatti.email).toBe('info@acme.example');
    expect(warnings).toEqual([]);
  });

  it('flags (but keeps) a partita_iva that fails checksum validation', () => {
    const { data, warnings } = applyAnagraficaPostProcessing({ ...emptyParty(), partita_iva: '12345678901' });

    expect(data.partita_iva).toBe('12345678901');
    expect(warnings).toContain('partita_iva "12345678901" failed checksum validation');
  });

  it('flags (but keeps) a codice_fiscale that fails checksum validation', () => {
    const { data, warnings } = applyAnagraficaPostProcessing({
      ...emptyParty(),
      codice_fiscale: 'RSSMRA80A01H501Z',
    });

    expect(data.codice_fiscale).toBe('RSSMRA80A01H501Z');
    expect(warnings).toContain('codice_fiscale "RSSMRA80A01H501Z" failed checksum validation');
  });

  it('flags (but keeps) a malformed codice_sdi', () => {
    const { data, warnings } = applyAnagraficaPostProcessing({ ...emptyParty(), codice_sdi: 'BAD' });

    expect(data.codice_sdi).toBe('BAD');
    expect(warnings).toContain('codice_sdi "BAD" has an invalid format');
  });

  it('flags (but keeps) a malformed CAP', () => {
    const { data, warnings } = applyAnagraficaPostProcessing({
      ...emptyParty(),
      indirizzo: { ...emptyParty().indirizzo, cap: '1' },
    });

    expect(data.indirizzo.cap).toBe('1');
    expect(warnings).toContain('cap "1" has an invalid format');
  });

  it('flags (but keeps) a malformed email and pec', () => {
    const { data, warnings } = applyAnagraficaPostProcessing({
      ...emptyParty(),
      contatti: { telefono: null, email: 'not-an-email', pec: 'also-not-an-email' },
    });

    expect(data.contatti.email).toBe('not-an-email');
    expect(data.contatti.pec).toBe('also-not-an-email');
    expect(warnings).toContain('email "not-an-email" has an invalid format');
    expect(warnings).toContain('pec "also-not-an-email" has an invalid format');
  });

  it('leaves every field null and reports no warnings for a fully empty record', () => {
    const { data, warnings } = applyAnagraficaPostProcessing(emptyParty());

    expect(data).toEqual(emptyParty());
    expect(warnings).toEqual([]);
  });
});
