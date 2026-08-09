import { describe, expect, it } from 'vitest';

import { findPersonName, parseAnagraficaText } from '../../../src/document/text.fields';

// Synthetic but checksum-valid: RSSMRA80A01H501U encodes cognome "Rossi"
// (RSS) and nome "Mario" (MRA).
const CF_MARIO_ROSSI = 'RSSMRA80A01H501U';

describe('findPersonName', () => {
  it('reads an unlabelled name line when a personal fiscal code anchors it', () => {
    const text = 'Spett.le\nMario Rossi\nVia delle Betulle 5\n20100 Milano (MI)';
    expect(findPersonName(text, CF_MARIO_ROSSI)).toEqual({ nome: 'Mario', cognome: 'Rossi' });
  });

  it('fixes the order when the document writes "Cognome Nome"', () => {
    const text = 'Spett.le\nRossi Mario\nVia delle Betulle 5';
    expect(findPersonName(text, CF_MARIO_ROSSI)).toEqual({ nome: 'Mario', cognome: 'Rossi' });
  });

  it('reads an all-caps name, preserving the document casing', () => {
    // No title-casing here on purpose: nome/cognome are not normalized on
    // the vision path either, and folding case would mangle "D'ANGELO".
    expect(findPersonName('MARIO ROSSI\nVia Milano 5', CF_MARIO_ROSSI)).toEqual({
      nome: 'MARIO',
      cognome: 'ROSSI',
    });
  });

  it('stays off entirely without a personal fiscal code, rather than guess', () => {
    // Exactly the false positive the anchor exists to prevent: two
    // capitalized words that are a business, not a person.
    expect(findPersonName('Bottega Utensili\nVia dei Tigli 27', null)).toEqual({
      nome: null,
      cognome: null,
    });
  });

  it('rejects a two-word line that the fiscal code contradicts', () => {
    expect(findPersonName('Spett.le\nLuigi Bianchi\nVia Roma 1', CF_MARIO_ROSSI)).toEqual({
      nome: null,
      cognome: null,
    });
  });

  it('skips label, address, contact and company lines', () => {
    const text = [
      'Codice destinatario',
      'Via Betulle',
      'Studio Bianchi',
      'PEC certificata',
      'Mario Rossi',
    ].join('\n');
    expect(findPersonName(text, CF_MARIO_ROSSI)).toEqual({ nome: 'Mario', cognome: 'Rossi' });
  });

  it('honours an explicit label even without a fiscal code', () => {
    expect(findPersonName('Intestatario: Mario Rossi', null)).toEqual({
      nome: 'Mario',
      cognome: 'Rossi',
    });
  });

  it('leaves a three-token name null instead of splitting it wrongly', () => {
    expect(findPersonName('Intestatario: Maria Luisa Rossi', null)).toEqual({
      nome: null,
      cognome: null,
    });
  });
});

describe('parseAnagraficaText', () => {
  it('never reads a name for a company, even next to a personal-looking line', () => {
    const result = parseAnagraficaText(
      'Bottega Utensili Padana S.r.l.\nVia dei Tigli 27\n37121 Verona (VR)\nP.IVA 01234567897',
    );
    expect(result.ragione_sociale).toBe('Bottega Utensili Padana S.r.l.');
    expect(result.nome).toBeNull();
    expect(result.cognome).toBeNull();
    expect(result.tipo_soggetto).toBe('persona_giuridica');
  });

  it('fills nome/cognome for a natural person', () => {
    const result = parseAnagraficaText(
      `Spett.le\nMario Rossi\nVia delle Betulle 5\n20100 Milano (MI)\nC.F. ${CF_MARIO_ROSSI}`,
    );
    expect(result).toMatchObject({
      nome: 'Mario',
      cognome: 'Rossi',
      codice_fiscale: CF_MARIO_ROSSI,
      tipo_soggetto: 'persona_fisica',
    });
  });
});
