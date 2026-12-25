/**
 * Color manipulation utilities for pattern generators.
 */

/**
 * Returns true when `value` is a syntactically valid hex color.
 *
 * Accepted forms (case-insensitive, leading `#` optional):
 *   - 3-digit:  `#rgb`  / `rgb`
 *   - 6-digit:  `#rrggbb` / `rrggbb`
 *
 * 8-digit alpha forms (`#rrggbbaa`) are intentionally rejected here — the slot
 * editor stores opaque palette entries only. If alpha support is needed later,
 * extend this with a separate `isHexColorWithAlpha` helper rather than
 * loosening this predicate.
 */
export function isHexColor(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const stripped = value.startsWith('#') ? value.slice(1) : value;
  return /^[0-9a-fA-F]{3}$/.test(stripped) || /^[0-9a-fA-F]{6}$/.test(stripped);
}

/**
 * Coerce a user-typed hex string to the canonical `#rrggbb` lowercase form.
 *
 * Accepts the same inputs as {@link isHexColor}. Returns `null` for invalid
 * input so callers can decide whether to surface a validation error or fall
 * back to the previous value.
 */
export function normalizeHex(value: string): string | null {
  if (!isHexColor(value)) return null;
  let h = value.startsWith('#') ? value.slice(1) : value;
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  return `#${h.toLowerCase()}`;
}

/**
 * Parse a hex color string to [r, g, b] (0-255).
 *
 * Supports `#rgb`, `#rrggbb`, and `#rrggbbaa` — the alpha pair of an 8-digit
 * body is parsed and discarded. This mirrors the GPU lane's
 * `hexToSrgbFloats` (`packages/pattern-gen-viewer/src/utils/gpu-uniforms.ts`)
 * and matches every form `HEX_COLOR_PATTERN` (`scheme-resolve.ts`) admits
 * into a valid `ColorScheme`: `validateScheme` calling a palette entry valid
 * must imply this parser can render it, or the CPU lane crashes mid-generate
 * on a scheme the validator already approved (pgen#4378).
 */
export function hexToRgb(hex: string): [number, number, number] {
  let h = hex.replace('#', '');
  // Expand 3-digit shorthand (#fff → ffffff)
  if (/^[0-9a-fA-F]{3}$/.test(h)) {
    h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  }
  // Drop the alpha pair from an 8-digit #rrggbbaa body.
  if (/^[0-9a-fA-F]{8}$/.test(h)) {
    h = h.slice(0, 6);
  }
  if (!/^[0-9a-fA-F]{6}$/.test(h)) {
    throw new Error(`Invalid hex color: "${hex}"`);
  }
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

/** Convert [r, g, b] (0-255) to hex string */
export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${clamp(r).toString(16).padStart(2, '0')}${clamp(g).toString(16).padStart(2, '0')}${clamp(b).toString(16).padStart(2, '0')}`;
}

/** Linearly interpolate between two hex colors by t (0-1) */
export function lerpColor(c1: string, c2: string, t: number): string {
  const [r1, g1, b1] = hexToRgb(c1);
  const [r2, g2, b2] = hexToRgb(c2);
  return rgbToHex(
    r1 + (r2 - r1) * t,
    g1 + (g2 - g1) * t,
    b1 + (b2 - b1) * t,
  );
}

/** Darken a hex color by factor (0 = black, 1 = unchanged) */
export function darken(hex: string, factor: number): string {
  const [r, g, b] = hexToRgb(hex);
  return rgbToHex(r * factor, g * factor, b * factor);
}

/** Lighten a hex color by factor (0 = unchanged, 1 = white) */
export function lighten(hex: string, factor: number): string {
  const [r, g, b] = hexToRgb(hex);
  return rgbToHex(
    r + (255 - r) * factor,
    g + (255 - g) * factor,
    b + (255 - b) * factor,
  );
}

/** Adjust alpha of a hex color, returning rgba() string */
export function withAlpha(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  // node-canvas draws an alpha below 0 or with an exponent (JavaScript writes 0.0000001 as 1e-7) as opaque.
  return `rgba(${r},${g},${b},${alpha < 1e-6 ? 0 : alpha})`;
}

/** Convert RGB (0-255) to HSL (h: 0-360, s: 0-100, l: 0-100) */
export function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) {
    return { h: 0, s: 0, l: l * 100 };
  }
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  switch (max) {
    case r:
      h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
      break;
    case g:
      h = ((b - r) / d + 2) / 6;
      break;
    default:
      h = ((r - g) / d + 4) / 6;
      break;
  }
  return { h: h * 360, s: s * 100, l: l * 100 };
}

/** Helper for hslToRgb — hoisted to module scope to avoid reallocation per call. */
function hue2rgb(p: number, q: number, t: number): number {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

/** Convert HSL (h: 0-360, s: 0-100, l: 0-100) to RGB (0-255) */
export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  h /= 360;
  s /= 100;
  l /= 100;
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, h) * 255),
    Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
}
