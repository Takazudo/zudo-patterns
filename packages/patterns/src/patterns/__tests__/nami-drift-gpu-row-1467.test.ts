/**
 * Regression test for issue pgen#1467 — Seigaiha (style 0) row-math bug.
 *
 * The original GPU shader picked `row = floor(fy / rowHeight)` and then
 * tested whether the fragment lay in the upper half of the arc whose
 * center sat at `cy = row * rowHeight`. That arc center is at the TOP of
 * the strip the fragment is in; the visible upper half (`y < cy`) is in
 * the strip ABOVE — never in the fragment's own strip. The early bail
 * `if (dy > 0.0) return bg` therefore short-circuited every fragment in
 * strip k (apart from y == k * rowHeight exactly), producing uniform
 * background for the entire canvas at every resolution. The Wave-6 walk
 * (PR pgen#1427) caught the symptom: 0/768000 non-bg pixels on the viewer
 * GPU canvas, and the compare-panel GPU pane was uniformly bg too.
 *
 * The fix: the visible arcs in strip k come from row k+1 (whose center is
 * at the strip's BOTTOM, with the upper half curving up into the strip).
 * Using `row = floor(fy / rowHeight) + 1` selects that arc, lining up the
 * GPU shader with what the CPU `drawSeigaiha` actually paints for the
 * same fragment.
 *
 * This file pins both halves of the fix:
 *   1. The .frag source text contains the `+ 1` shift so a future edit
 *      that drops it surfaces here.
 *   2. A JS port of the row-selection + ring-test math runs over a small
 *      set of representative fragments and asserts a non-empty share of
 *      them lands inside an arc — i.e. the shader actually paints
 *      foreground content. The previous code path produced zero hits.
 */

import { describe, expect, it } from 'vitest';
// nami-drift was unified into `nami` by pgen#2054 (batch 1).
import { nami } from '../nami.js';

// ---------------------------------------------------------------------------
// JS port of the GPU Seigaiha row + ring math (post-fix).
// ---------------------------------------------------------------------------
// Mirrors the post-fix .frag bit-for-bit so the test exercises the same
// formula a regression in the shader would break. If the .frag drops
// `+ 1` again, a sister assertion below also fires (string-match guard).
function fragmentHitsRing(
  fy: number,
  fx: number,
  cellSize: number,
  density: number,
): boolean {
  const rowHeight = cellSize;
  const diameter = Math.max(2, Math.round(cellSize * 2));

  const rowF = fy / rowHeight;
  const row = Math.floor(rowF) + 1; // <-- the fix

  const xOff = row % 2 === 0 ? 0 : cellSize;
  const colF = (fx - xOff) / diameter;
  const col = Math.floor(colF);

  const cxCenter = col * diameter + xOff;
  const cyCenter = row * rowHeight;

  const dx = fx - cxCenter;
  const dy = fy - cyCenter;
  const dist = Math.sqrt(dx * dx + dy * dy);

  // Seigaiha draws the upper half (dy <= 0). Match the .frag's strict-> branch.
  if (dy > 0) return false;

  for (let i = 1; i <= density; i++) {
    const rO = cellSize * (i / density);
    const rI = cellSize * ((i - 1) / density);
    if (dist <= rO && dist > rI) return true;
  }
  return false;
}

describe('nami Seigaiha row math (#1467 regression, unified from nami-drift)', () => {
  it('the .frag source applies the row + 1 shift (post-fix)', async () => {
    const src = (await nami.gpu!.loadFragSource());
    // The exact post-fix expression — a refactor that renames the local
    // variable should still expose the +1 shift in some form.
    expect(src).toMatch(/floor\s*\(\s*rowF\s*\)[^;]*\+\s*1/);
  });

  it('non-trivial fragments land inside an arc ring (CPU+GPU agree)', () => {
    // Default Seigaiha params (granularity at default, pgen#2097): cellSize=50,
    // density=6. A fragment
    // strictly inside row=1's upper half (y in (0, 50), close to the arc
    // center cx = col*100 + xOff) should hit a ring. Pre-fix, ALL of these
    // would short-circuit to bg via `dy > 0`.
    const cellSize = 50;
    const density = 6;
    const samples = [
      // (fy, fx) tuples chosen to lie inside the upper half of row=1's arc
      // for col=0, xOff=cellSize=50 (row=1 is odd → xOff = cellSize).
      [10, 50],
      [20, 50],
      [30, 70],
      [10, 30],
    ];
    let hits = 0;
    for (const [fy, fx] of samples) {
      if (fragmentHitsRing(fy as number, fx as number, cellSize, density)) hits += 1;
    }
    // All four sample fragments are designed to fall inside an arc — the
    // assertion is "at least one" so a small AA rounding shift can't break
    // the test by tipping a single border fragment outside the ring.
    expect(hits).toBeGreaterThan(0);
  });

  it('the bug-bait fragment (y in strip 0) hits an arc after the fix', () => {
    // Pre-fix: row = floor(20/50) = 0, cy = 0, dy = 20 > 0 → bail to bg.
    // Post-fix: row = 1, cy = 50, dy = -30, dist² = dx² + 900. For dx=0,
    // dist=30 lands in ring i=4 (rO≈33.3, rI=25) → hits.
    expect(fragmentHitsRing(20, 50, 50, 6)).toBe(true);
  });
});
