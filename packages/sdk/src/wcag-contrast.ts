/**
 * WCAG 2 contrast ratio utilities.
 *
 * Implements the WCAG 2.1 relative-luminance formula:
 * https://www.w3.org/TR/WCAG21/#dfn-contrast-ratio
 *
 * Score thresholds (3 buckets only — no large-text AA+ bucket):
 *   ratio < 4.5  → 'Fail'
 *   4.5 ≤ ratio < 7 → 'AA'
 *   ratio ≥ 7   → 'AAA'
 */

import { hexToRgb } from './color-utils.js';

/**
 * Contrast score bucket — exactly three values matching the WCAG AA·AAA·Fail model.
 * 'AA' covers [4.5, 7). 'AAA' covers [7, 21]. 'Fail' covers [1, 4.5).
 */
export type ContrastScoreLabel = 'Fail' | 'AA' | 'AAA';

/** Convert a single 0-255 sRGB channel to its linear-light value. */
function linearize(channel8bit: number): number {
  const c = channel8bit / 255;
  // WCAG 2 formula (IEC 61966-2-1 sRGB TRC)
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/**
 * Compute WCAG 2 relative luminance for a hex color.
 * Luminance is in [0, 1] — 0 for black, 1 for white.
 */
function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  // WCAG 2 luminance formula: Y = 0.2126 R + 0.7152 G + 0.0722 B
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

/**
 * Compute WCAG 2 contrast ratio between two hex colors.
 * Result is in [1, 21]. The order of arguments does not matter.
 *
 * Examples:
 *   contrastRatio('#000000', '#ffffff') === 21
 *   contrastRatio('#ffffff', '#000000') === 21
 */
export function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  // WCAG 2 contrast ratio formula
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Map a WCAG 2 contrast ratio to a score label.
 *
 * Buckets (no large-text AA+ bucket):
 *   ratio < 4.5           → 'Fail'
 *   4.5 ≤ ratio < 7       → 'AA'
 *   ratio ≥ 7             → 'AAA'
 */
export function contrastScore(ratio: number): ContrastScoreLabel {
  if (ratio >= 7) return 'AAA';
  if (ratio >= 4.5) return 'AA';
  return 'Fail';
}
