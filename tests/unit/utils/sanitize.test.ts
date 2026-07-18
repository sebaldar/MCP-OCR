import { describe, expect, it } from 'vitest';

import { sanitizeText } from '../../../src/utils/sanitize';

describe('sanitizeText', () => {
  it('trims leading and trailing whitespace', () => {
    expect(sanitizeText('   hello world   ')).toBe('hello world');
  });

  it('collapses repeated horizontal whitespace', () => {
    expect(sanitizeText('hello    world')).toBe('hello world');
  });

  it('preserves newlines as structural whitespace', () => {
    expect(sanitizeText('line one\nline two')).toBe('line one\nline two');
  });

  it('normalizes Unicode to NFC', () => {
    const decomposed = 'é'; // "e" + combining acute accent
    expect(sanitizeText(decomposed)).toBe('é'); // "é" (precomposed)
  });

  it('removes zero-width and bidi control characters', () => {
    const withInvisible = 'hel​lo‪world‬';
    expect(sanitizeText(withInvisible)).toBe('helloworld');
  });

  it('removes the UTF-8 BOM character', () => {
    expect(sanitizeText('﻿hello')).toBe('hello');
  });

  it('strips NUL control characters entirely, unlike tab which is collapsed as horizontal whitespace', () => {
    expect(sanitizeText('a\x00b')).toBe('ab');
    expect(sanitizeText('a\tb')).toBe('a b');
  });

  it('returns an empty string for input that is only whitespace/invisible characters', () => {
    expect(sanitizeText('   ​​   ')).toBe('');
  });
});
