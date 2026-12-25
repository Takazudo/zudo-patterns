import { describe, expect, it } from 'vitest';

import { COLOR_SCHEMES, type ColorScheme } from '../color-schemes.js';
import { makeBuiltinSchemeId, makeUserSchemeId } from '../scheme-id.js';
import {
  getRole,
  paletteAt,
  resolveSchemeReference,
  validateScheme,
} from '../scheme-resolve.js';

/** Test helper: build a minimally-valid ColorScheme. */
function scheme(
  partial: Partial<ColorScheme> & { palette: string[] },
): ColorScheme {
  return {
    id: partial.id ?? makeUserSchemeId('test-uuid'),
    name: partial.name ?? 'Test Scheme',
    palette: partial.palette,
    semantic: partial.semantic,
  };
}

describe('paletteAt', () => {
  const s = scheme({ palette: ['#a', '#b', '#c'] });

  it('returns palette[n] for in-range positive index', () => {
    expect(paletteAt(s, 0)).toBe('#a');
    expect(paletteAt(s, 1)).toBe('#b');
    expect(paletteAt(s, 2)).toBe('#c');
  });

  it('wraps with modulo for n >= length', () => {
    // Distinction case: paletteAt(s, 5) on 3-color → palette[5 % 3] = palette[2]
    expect(paletteAt(s, 5)).toBe('#c');
    expect(paletteAt(s, 3)).toBe('#a');
    expect(paletteAt(s, 6)).toBe('#a');
  });

  it('wraps correctly for negative indices', () => {
    expect(paletteAt(s, -1)).toBe('#c');
    expect(paletteAt(s, -2)).toBe('#b');
    expect(paletteAt(s, -3)).toBe('#a');
    expect(paletteAt(s, -4)).toBe('#c');
  });
});

describe('getRole', () => {
  it('walks default fallback chain on a 2-color scheme', () => {
    // Distinction case: getRole(s, 'muted') on 2-color → palette[1]
    // Chain for muted is [3, 1, 0]; slot 3 doesn't exist, slot 1 does.
    const s = scheme({ palette: ['#bg', '#fg'] });
    expect(getRole(s, 'muted')).toBe('#fg');
    expect(getRole(s, 'border')).toBe('#fg');
    expect(getRole(s, 'fg')).toBe('#fg');
    expect(getRole(s, 'bg')).toBe('#bg');
    expect(getRole(s, 'surface')).toBe('#bg');
  });

  it('uses numeric semantic override when in range', () => {
    const s = scheme({
      palette: ['#a', '#b', '#c'],
      semantic: { accent: 2 },
    });
    expect(getRole(s, 'accent')).toBe('#c');
  });

  it('uses string semantic override directly', () => {
    const s = scheme({
      palette: ['#a', '#b'],
      semantic: { accent: '#ff0000' },
    });
    expect(getRole(s, 'accent')).toBe('#ff0000');
  });

  it('ignores out-of-range numeric override and falls through', () => {
    // accent override 99 is out of range → fall through to chain [2,1,0]
    // chain on a 2-color palette → slot 1.
    const s = scheme({
      palette: ['#a', '#b'],
      semantic: { accent: 99 },
    });
    expect(getRole(s, 'accent')).toBe('#b');
  });

  it('walks a 3-color palette chain for accent', () => {
    const s = scheme({ palette: ['#a', '#b', '#c'] });
    expect(getRole(s, 'accent')).toBe('#c');
    expect(getRole(s, 'success')).toBe('#c');
    expect(getRole(s, 'error')).toBe('#c');
  });
});

describe('validateScheme', () => {
  it('rejects 1-color palette with the right error message', () => {
    const s: ColorScheme = {
      id: makeBuiltinSchemeId('Mono'),
      name: 'Mono',
      palette: ['#000000'],
    };
    const result = validateScheme(s);
    expect(result.ok).toBe(false);
    expect(result.errors).toContain('palette must have at least 2 colors');
  });

  it('rejects invalid hex entries', () => {
    const s: ColorScheme = {
      id: makeBuiltinSchemeId('Bad'),
      name: 'Bad',
      palette: ['#ffffff', 'not-a-color'],
    };
    const result = validateScheme(s);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('palette[1] is not a valid hex color'))).toBe(true);
  });

  it('rejects invalid id format', () => {
    const s: ColorScheme = {
      id: 'INVALID:no-prefix-allowed',
      name: 'X',
      palette: ['#000', '#fff'],
    };
    const result = validateScheme(s);
    expect(result.ok).toBe(false);
    expect(result.errors).toContain('id has invalid format');
  });

  it('rejects out-of-range numeric semantic override', () => {
    const s: ColorScheme = {
      id: makeBuiltinSchemeId('OOR'),
      name: 'OOR',
      palette: ['#000', '#fff'],
      semantic: { accent: 5 },
    };
    const result = validateScheme(s);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('semantic[accent]') && e.includes('out of palette range'))).toBe(true);
  });

  it('accepts #rgb, #rrggbb, and #rrggbbaa hex forms', () => {
    const s: ColorScheme = {
      id: makeBuiltinSchemeId('Hex Forms'),
      name: 'Hex Forms',
      palette: ['#fff', '#ffffff', '#ffffffff', '#abc', '#abcdef', '#abcdef12'],
    };
    expect(validateScheme(s).ok).toBe(true);
  });

  it('rejects empty name and oversized name', () => {
    const empty: ColorScheme = {
      id: makeBuiltinSchemeId('e'),
      name: '',
      palette: ['#000', '#fff'],
    };
    expect(validateScheme(empty).errors).toContain('name must be 1..64 characters');

    const huge: ColorScheme = {
      id: makeBuiltinSchemeId('huge'),
      name: 'x'.repeat(65),
      palette: ['#000', '#fff'],
    };
    expect(validateScheme(huge).errors).toContain('name must be 1..64 characters');
  });

  it('accepts a well-formed scheme with all features', () => {
    const s: ColorScheme = {
      id: makeUserSchemeId('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'),
      name: 'My Scheme',
      palette: ['#000000', '#ffffff', '#ff0000'],
      semantic: { accent: 2, error: '#ff0000' },
    };
    expect(validateScheme(s)).toEqual({ ok: true, errors: [] });
  });

  it('all built-in presets pass validateScheme', () => {
    for (const preset of COLOR_SCHEMES) {
      const result = validateScheme(preset);
      expect(result.ok, `${preset.name}: ${result.errors.join(', ')}`).toBe(true);
    }
  });

  it('every built-in preset acquires a builtin: id', () => {
    for (const preset of COLOR_SCHEMES) {
      expect(preset.id.startsWith('builtin:')).toBe(true);
    }
  });
});

describe('resolveSchemeReference', () => {
  it('round-trips a known builtin id', () => {
    const dracula = COLOR_SCHEMES.find((s) => s.id === 'builtin:dracula')!;
    expect(resolveSchemeReference(dracula.id, COLOR_SCHEMES)).toBe(dracula.id);
  });

  it('returns the first builtin id when input is unknown (display names no longer resolve — resolveLegacyName removed)', () => {
    const fallback = COLOR_SCHEMES[0].id;
    expect(resolveSchemeReference('Dracula', COLOR_SCHEMES)).toBe(fallback);
    expect(resolveSchemeReference('nope nope nope', COLOR_SCHEMES)).toBe(fallback);
    expect(resolveSchemeReference('builtin:does-not-exist', COLOR_SCHEMES)).toBe(fallback);
  });
});
