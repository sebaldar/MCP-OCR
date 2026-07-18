import { describe, expect, it } from 'vitest';

import { isVisionImageMimeType } from '../../../src/providers/vision.provider';

describe('isVisionImageMimeType', () => {
  it.each(['image/jpeg', 'image/png', 'image/webp'] as const)('accepts %s', (mimeType) => {
    expect(isVisionImageMimeType(mimeType)).toBe(true);
  });

  it.each(['application/pdf', 'application/xml', 'application/pkcs7-mime'] as const)(
    'rejects %s',
    (mimeType) => {
      expect(isVisionImageMimeType(mimeType)).toBe(false);
    },
  );
});
