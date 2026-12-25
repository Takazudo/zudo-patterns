import { describe, expect, it } from 'vitest';
import { hexToRgb, isHexColor, normalizeHex, withAlpha } from '../color-utils.js';
import { HEX_COLOR_PATTERN } from '../scheme-resolve.js';

describe('isHexColor', () => {
  it('accepts 3-digit hex with leading hash', () => {
    expect(isHexColor('#fff')).toBe(true);
    expect(isHexColor('#0aF')).toBe(true);
  });

  it('accepts 6-digit hex with leading hash', () => {
    expect(isHexColor('#000000')).toBe(true);
    expect(isHexColor('#abCDef')).toBe(true);
  });

  it('accepts hex without leading hash', () => {
    expect(isHexColor('fff')).toBe(true);
    expect(isHexColor('abCDef')).toBe(true);
  });

  it('rejects 8-digit (alpha) hex', () => {
    expect(isHexColor('#ffffffff')).toBe(false);
  });

  it('rejects malformed strings', () => {
    expect(isHexColor('')).toBe(false);
    expect(isHexColor('#')).toBe(false);
    expect(isHexColor('#xyz')).toBe(false);
    expect(isHexColor('#1234')).toBe(false);
    expect(isHexColor('1234567')).toBe(false);
    expect(isHexColor(' #fff ')).toBe(false);
  });

  it('rejects non-string values', () => {
    expect(isHexColor(undefined)).toBe(false);
    expect(isHexColor(null)).toBe(false);
    expect(isHexColor(0xff00ff)).toBe(false);
  });
});

describe('normalizeHex', () => {
  it('expands shorthand to 6-digit lowercase with hash', () => {
    expect(normalizeHex('#fff')).toBe('#ffffff');
    expect(normalizeHex('0Af')).toBe('#00aaff');
  });

  it('lowercases 6-digit form and adds the leading hash', () => {
    expect(normalizeHex('AbCdEf')).toBe('#abcdef');
    expect(normalizeHex('#112233')).toBe('#112233');
  });

  it('returns null on invalid input', () => {
    expect(normalizeHex('')).toBeNull();
    expect(normalizeHex('#xyz')).toBeNull();
    expect(normalizeHex('#1234')).toBeNull();
  });
});

describe('hexToRgb', () => {
  it('parses 3-digit shorthand', () => {
    expect(hexToRgb('#fff')).toEqual([255, 255, 255]);
    expect(hexToRgb('#f00')).toEqual([255, 0, 0]);
  });

  it('parses 6-digit hex', () => {
    expect(hexToRgb('#ff0000')).toEqual([255, 0, 0]);
    expect(hexToRgb('#2d2d2d')).toEqual([45, 45, 45]);
  });

  it('parses 8-digit hex by dropping the alpha pair (#4406)', () => {
    expect(hexToRgb('#11223344')).toEqual([17, 34, 51]);
    expect(hexToRgb('#ff0000ff')).toEqual([255, 0, 0]);
  });

  it('throws on invalid input', () => {
    expect(() => hexToRgb('#xyz')).toThrow('Invalid hex color');
    expect(() => hexToRgb('#1234')).toThrow('Invalid hex color');
    expect(() => hexToRgb('#123456789')).toThrow('Invalid hex color');
    expect(() => hexToRgb('not-a-color')).toThrow('Invalid hex color');
  });
});

/**
 * pgen#4378/pgen#4406 — `validateScheme` calling a palette entry valid (per
 * HEX_COLOR_PATTERN) must imply `hexToRgb` can render it, closing the gap
 * where an 8-digit scheme passed validation but crashed the CPU render lane.
 *
 * Body lengths are extracted from HEX_COLOR_PATTERN's own source rather than
 * hand-listed, so this stays true if the pattern ever grows a new form.
 */
describe('hexToRgb / HEX_COLOR_PATTERN parity', () => {
  const bodyLengths = Array.from(
    HEX_COLOR_PATTERN.source.matchAll(/\{(\d+)\}/g),
    (m) => Number(m[1]),
  );

  it('found the expected body-length alternatives in the pattern', () => {
    // Sanity check on the extraction itself, not a hand-listing of what
    // hexToRgb supports — if this ever fails, HEX_COLOR_PATTERN changed
    // shape and the extraction regex above may need to change with it.
    expect(bodyLengths.length).toBeGreaterThan(0);
  });

  it.each(bodyLengths)(
    'every %i-digit form HEX_COLOR_PATTERN accepts is parseable by hexToRgb',
    (len) => {
      const sample = `#${'1a'.repeat(Math.ceil(len / 2)).slice(0, len)}`;
      expect(HEX_COLOR_PATTERN.test(sample)).toBe(true);

      let rgb: [number, number, number] | undefined;
      expect(() => {
        rgb = hexToRgb(sample);
      }).not.toThrow();

      for (const channel of rgb!) {
        expect(channel).toBeGreaterThanOrEqual(0);
        expect(channel).toBeLessThanOrEqual(255);
        expect(Number.isInteger(channel)).toBe(true);
      }
    },
  );
});

describe('withAlpha', () => {
  it.each([
    [0.5, 'rgba(255,136,0,0.5)'],
    [1, 'rgba(255,136,0,1)'],
    [0.000001, 'rgba(255,136,0,0.000001)'],
    [1e-7, 'rgba(255,136,0,0)'],
    [-0.004, 'rgba(255,136,0,0)'],
    [Number.NaN, 'rgba(255,136,0,NaN)'],
  ])('writes the alpha %s in a form that node-canvas reads like a browser', (alpha, expected) => {
    expect(withAlpha('#ff8800', alpha)).toBe(expected);
  });
});
