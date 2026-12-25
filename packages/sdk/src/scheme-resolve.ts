/**
 * Scheme resolution helpers.
 *
 * This module is the single source of truth for:
 *   - {@link paletteAt}: index-into-palette with modulo wrap (for code that
 *     genuinely enumerates slots).
 *   - {@link capPaletteTo8} / {@link capSchemeTo8}: the LOGICAL render-palette
 *     cap (pgen#4363) — lengths 2..8 pass through untouched, >8 is truncated.
 *   - {@link canonicalPalette8}: the FIXED INDEXED PROJECTION (pgen#4363) — an
 *     8-slot materialized array for indexed consumers such as the GPU.
 *   - {@link getRole}: semantic-role lookup that walks `scheme.semantic`
 *     overrides then a default fallback chain.
 *   - {@link validateScheme}: structural validation of a ColorScheme.
 *   - {@link resolveSchemeReference}: resolve an id string to a known
 *     scheme id, falling back to the first known scheme when unresolved.
 */

import {
  SEMANTIC_DEFAULTS,
  type ColorScheme,
  type SemanticTokenName,
} from './color-schemes.js';
import {
  SCHEME_ID_PATTERN,
  type SchemeId,
} from './scheme-id.js';

/** Hex color matcher: accepts #rgb, #rrggbb, #rrggbbaa (case-insensitive). */
export const HEX_COLOR_PATTERN = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/**
 * Index into a palette with modulo wrap. Negative indices wrap correctly
 * (JS `%` returns negative for negative dividends, so we double-mod).
 *
 * Use this for pattern code that genuinely walks through palette slots
 * (e.g. "color stripe i with palette slot i % len"). For semantic lookups
 * (fg/bg/accent/etc.), use {@link getRole} instead.
 */
export function paletteAt(scheme: ColorScheme, n: number): string {
  const len = scheme.palette.length;
  if (len === 0) {
    throw new Error('paletteAt: scheme has empty palette');
  }
  const idx = ((n % len) + len) % len;
  return scheme.palette[idx];
}

/**
 * The canonical palette length: 1 background + 7 foreground.
 *
 * This is not a style choice — it mirrors `const int PALETTE_SIZE = 8` in
 * `packages/sdk/src/glsl/lib/palette.glsl`, which backs the
 * `uniform float u_palette[24]` (8 colors × 3 channels) that every GPU-backed
 * shader reads. The GPU lane physically cannot see a ninth color.
 */
export const CANONICAL_PALETTE_LENGTH = 8;

/**
 * Cap a **logical render palette** at {@link CANONICAL_PALETTE_LENGTH} (pgen#4363).
 *
 * Semantics, deliberately minimal:
 *   - length 0..8 → returned **as-is** (same array reference, no copy).
 *   - length > 8  → `palette.slice(0, 8)`.
 *
 * This is NOT the 8-slot indexed projection — see {@link canonicalPalette8}.
 * The distinction is load-bearing. CPU pattern code reads
 * `options.colorScheme.palette` directly and its LENGTH is observable:
 * `setupPatternColors` (`packages/sdk/src/setup.ts`) feeds
 * `palette.slice(1)` to `shuffleArray`, a Fisher-Yates that consumes exactly
 * `length - 1` `rand()` draws — so materializing a short palette out to 8
 * slots would shift the PRNG stream for every subsequent draw in the pattern
 * and shuffle the background color into the foreground set. Patterns also
 * branch on `fgColors.length` directly (e.g. `gradient-hue-cycle`,
 * `shooting-stars`). Short palettes must therefore reach pattern code with
 * their exact original length and contents.
 *
 * Note this is also NOT `expandCollapsePalette` (`expand-collapse-palette.ts`),
 * which lerp-interpolates brand-new colors when short and needs an
 * extraction-time `frequencies` array (plus a luminance/hue re-sort) when
 * long. That helper belongs to image-palette extraction; never call it from a
 * render path.
 */
export function capPaletteTo8(palette: readonly string[]): readonly string[] {
  return palette.length > CANONICAL_PALETTE_LENGTH
    ? palette.slice(0, CANONICAL_PALETTE_LENGTH)
    : palette;
}

/**
 * {@link capPaletteTo8} lifted to a whole {@link ColorScheme}.
 *
 * Returns the SAME scheme object when the palette already fits, so callers
 * that key caches or React memos on scheme identity (e.g. the viewer's
 * `paletteUniformsRef` scheme-identity cache) see no spurious invalidation.
 *
 * `semantic` overrides are carried through untouched: `getRole` already
 * ignores a numeric override that falls outside `palette.length`, so an
 * override pointing at a now-dropped slot degrades to the default fallback
 * chain rather than throwing.
 */
export function capSchemeTo8(scheme: ColorScheme): ColorScheme {
  if (scheme.palette.length <= CANONICAL_PALETTE_LENGTH) return scheme;
  return { ...scheme, palette: scheme.palette.slice(0, CANONICAL_PALETTE_LENGTH) };
}

/**
 * The **fixed indexed projection** (pgen#4363): materialize exactly
 * {@link CANONICAL_PALETTE_LENGTH} slots where slot `i` = `palette[i % len]`.
 *
 * For indexed consumers only — chiefly the GPU lane, whose `u_palette[24]`
 * uniform has 8 physical slots that must all be filled. Do NOT hand the
 * result back to CPU pattern code as a render palette; see
 * {@link capPaletteTo8} for why materializing 8 slots breaks CPU rendering.
 *
 * A palette longer than 8 projects to its first 8 entries (`i % len === i`
 * for `i < 8 <= len`), so this agrees with {@link capPaletteTo8} slot-for-slot
 * at every index 0..7 for every input length — that agreement is the whole
 * point of the pairing.
 *
 * **Empty input returns 8 × `'#000000'` rather than throwing**, unlike
 * {@link paletteAt}, which throws on an empty palette. The difference is
 * intentional: `paletteAt` is called from CPU pattern code where an empty
 * palette is a bug worth surfacing loudly, whereas this projection feeds the
 * GPU's RAF hot path, where a throw would kill the render loop. Black slots
 * make the broken scheme visually obvious instead. The documented contract is
 * `length >= 2` (`color-schemes.ts`), so neither branch should ever fire.
 */
export function canonicalPalette8(palette: readonly string[]): string[] {
  const len = palette.length;
  const out: string[] = new Array(CANONICAL_PALETTE_LENGTH);
  for (let i = 0; i < CANONICAL_PALETTE_LENGTH; i += 1) {
    out[i] = len === 0 ? '#000000' : palette[i % len];
  }
  return out;
}

/**
 * Resolve a semantic token to a hex color.
 *
 * Walk order:
 *   1. If `scheme.semantic[role]` is a string, return it directly (literal hex).
 *   2. If `scheme.semantic[role]` is a number AND in range, return
 *      `scheme.palette[index]`.
 *   3. Walk `SEMANTIC_DEFAULTS[role].fallbackChain`, picking the first index
 *      that fits inside `scheme.palette.length`.
 *   4. If the caller passed `fallback`, return it.
 *   5. Otherwise return `scheme.palette[0]` as last resort.
 */
export function getRole(
  scheme: ColorScheme,
  role: SemanticTokenName,
  fallback?: string,
): string {
  const override = scheme.semantic?.[role];

  // 1. Literal hex override
  if (typeof override === 'string') {
    return override;
  }

  // 2. Numeric palette-index override (only if in range)
  if (typeof override === 'number') {
    if (Number.isInteger(override) && override >= 0 && override < scheme.palette.length) {
      return scheme.palette[override];
    }
    // Fall through: out-of-range overrides are ignored, not thrown.
  }

  // 3. Walk the default fallback chain
  const chain = SEMANTIC_DEFAULTS[role]?.fallbackChain ?? [];
  const len = scheme.palette.length;
  for (const idx of chain) {
    if (idx >= 0 && idx < len) {
      return scheme.palette[idx];
    }
  }

  // 4. Caller fallback
  if (typeof fallback === 'string') {
    return fallback;
  }

  // 5. Last resort
  return scheme.palette[0];
}

/** Result of {@link validateScheme}. */
export interface SchemeValidationResult {
  ok: boolean;
  errors: string[];
}

/**
 * Validate a {@link ColorScheme} against the runtime invariants:
 *   - `id` matches `SCHEME_ID_PATTERN` (`builtin:<slug>` or `user:<uuid>`).
 *   - `name` length is 1..64.
 *   - `palette.length >= 2`.
 *   - Each palette entry is a valid hex color (#rgb / #rrggbb / #rrggbbaa).
 *   - Numeric semantic overrides are within palette range.
 */
export function validateScheme(scheme: ColorScheme): SchemeValidationResult {
  const errors: string[] = [];

  if (!scheme || typeof scheme !== 'object') {
    return { ok: false, errors: ['scheme must be an object'] };
  }

  // id
  if (typeof scheme.id !== 'string' || !SCHEME_ID_PATTERN.test(scheme.id)) {
    errors.push('id has invalid format');
  }

  // name
  if (
    typeof scheme.name !== 'string' ||
    scheme.name.length < 1 ||
    scheme.name.length > 64
  ) {
    errors.push('name must be 1..64 characters');
  }

  // palette
  if (!Array.isArray(scheme.palette)) {
    errors.push('palette must be an array');
  } else {
    if (scheme.palette.length < 2) {
      errors.push('palette must have at least 2 colors');
    }
    scheme.palette.forEach((entry, idx) => {
      if (typeof entry !== 'string' || !HEX_COLOR_PATTERN.test(entry)) {
        errors.push(`palette[${idx}] is not a valid hex color`);
      }
    });
  }

  // semantic overrides — only check numeric ones for in-range
  if (scheme.semantic && typeof scheme.semantic === 'object') {
    const paletteLen = Array.isArray(scheme.palette) ? scheme.palette.length : 0;
    for (const [role, value] of Object.entries(scheme.semantic)) {
      if (typeof value === 'number') {
        if (!Number.isInteger(value) || value < 0 || value >= paletteLen) {
          errors.push(`semantic[${role}] index ${value} is out of palette range`);
        }
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

/**
 * Resolve any string to a known SchemeId.
 *
 *  - If `value` is already a `builtin:` or `user:` id and matches a known
 *    scheme, return it as-is.
 *  - Else fall back to `knownSchemes[0].id`. Caller is responsible for
 *    ordering knownSchemes so the safe default sits first (typically the
 *    list of built-ins). This silent fallback is intentional (pre-release):
 *    an old `?scheme=<display-name>` share link should degrade to the
 *    default scheme, not crash.
 */
export function resolveSchemeReference(
  value: string,
  knownSchemes: ColorScheme[],
): SchemeId {
  if (knownSchemes.length === 0) {
    throw new Error('resolveSchemeReference: knownSchemes must not be empty');
  }

  if (typeof value === 'string' && (value.startsWith('builtin:') || value.startsWith('user:'))) {
    const hit = knownSchemes.find((s) => s.id === value);
    if (hit) return hit.id;
    // Unknown id: fall through to default.
  }

  return knownSchemes[0].id;
}
