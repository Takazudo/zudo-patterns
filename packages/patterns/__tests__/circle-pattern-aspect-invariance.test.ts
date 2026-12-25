/**
 * Aspect-ratio invariance test for circle-based patterns (Sub pgen#1369 / Epic pgen#1366).
 *
 * For every circle-producing pattern in the list below, renders at three
 * viewport shapes (800×800 square, 1200×630 wide, 630×1200 tall) and asserts
 * that sampled dot/circle features remain circular.
 *
 * pulsing-dot-grid is expected to FAIL today because its CPU renderer maps UV
 * coordinates as `sx = (x/width) * gridDensity` and
 * `sy = (y/height) * gridDensity`.  On a non-square viewport this stretches
 * dots into ellipses along the long axis.  Sub 5 / pgen#1371 will fix it.
 *
 * All other patterns (halftone, halftone-pulse, stipple) draw filled circles
 * via ctx.arc() which produces geometrically perfect circles in canvas-pixel
 * space regardless of viewport aspect.  These tests serve as permanent
 * regression guards: if a future change introduces asymmetric UV normalisation
 * into any of these patterns, the tests will fail loudly.
 *
 * phyllotaxis is NO LONGER in this list. Epic pgen#2522 upgraded it in-place from a
 * CPU-only static ctx.arc() dot spiral into an animated GPU pattern that renders
 * a continuous per-pixel nearest-seed field (hard-edged, flat-topped discs
 * written via putImageData — not ctx.arc()). The blob sampler here requires a
 * single Gaussian-like peak per dot and cannot extract features from large
 * flat-topped multi-color discs, so the old static-dot contract no longer
 * applies. Its render (including the pgen#1467 aspect-invariance / non-empty
 * guarantee) is now covered by phyllotaxis-animated.test.ts.
 *
 * Measurement strategy:
 *
 *   pulsing-dot-grid — `sampleDotsAtGrid`: direct measurement at every known
 *     grid-cell-centre position.  The grid layout is deterministic (cell i,j
 *     centres at ((i+0.5)/density * W, (j+0.5)/density * H)), so no detection
 *     step is needed.  The bug produces aspect ratios of ~1.9 on a 1200×630
 *     canvas, far above the 5 % tolerance.
 *
 *   ctx.arc() patterns — `sampleDots` + median aspect ratio: generic local-
 *     maxima blob detection followed by FWHM measurement.  The *median* over
 *     ≥4 samples suppresses the ~8 % discretisation noise that arises from
 *     measuring small (~10 px diameter) dots in integer-pixel space.  The
 *     median of many circular-dot measurements converges to within 3 % of 1.0,
 *     well inside the 5 % tolerance.
 *
 * op-art and meander are STROKE_CIRCLE patterns: they draw arcs as strokes /
 * tiny accent dots rather than solid filled discs.  The blob sampler cannot
 * extract reliable isolated circular features from their outputs, so they are
 * tested for render-correctness only (no pixel-level aspect assertion).  Both
 * patterns use ctx.arc() which is definitionally circular, so the omission is
 * safe.
 *
 * Tests are NOT marked .skip — they fail loudly on the buggy code until
 * Sub 5 / pgen#1371 lands.
 */

import { describe, it, expect } from 'vitest';
import { createCanvas } from 'canvas';
import {
  createRandom,
  type ColorScheme,
  type PatternOptions,
  hexToRgb,
  getRole,
} from '@takazudo/zudo-patterns-sdk';
import { patternsByName } from '../src/patterns/index.js';
import {
  sampleDotsAtGrid,
  sampleDots,
  median,
} from './helpers/dot-sampler.js';

// ---------------------------------------------------------------------------
// Polyfill Path2D for guilloche (no-op stub; not exercised by these patterns
// but guards against side-effect imports from the pattern registry index).
// ---------------------------------------------------------------------------
class StubPath2D {
  moveTo() {}
  lineTo() {}
  bezierCurveTo() {}
  quadraticCurveTo() {}
  closePath() {}
}
if (typeof (globalThis as { Path2D?: unknown }).Path2D === 'undefined') {
  (globalThis as { Path2D?: unknown }).Path2D = StubPath2D;
}

// ---------------------------------------------------------------------------
// Fixed colour scheme: high contrast so dot features read clearly.
// ---------------------------------------------------------------------------
const TEST_SCHEME: ColorScheme = {
  id: 'builtin:aspect-test',
  name: 'Aspect Test',
  palette: [
    '#0a0a0a', // bg — near black
    '#ffffff', // fg 1 — white
    '#ff4444', // fg 2
    '#44ff44', // fg 3
    '#4444ff', // fg 4
    '#ffff44', // fg 5
    '#ff44ff', // fg 6
    '#44ffff', // fg 7
  ],
};

/**
 * Three viewport shapes from the issue spec:
 *   - 800×800 square baseline
 *   - 1200×630 wide (OGP landscape)
 *   - 630×1200 tall (portrait)
 */
const VIEWPORTS = [
  { width: 800, height: 800, label: '800×800 (1:1)' },
  { width: 1200, height: 630, label: '1200×630 (wide)' },
  { width: 630, height: 1200, label: '630×1200 (tall)' },
] as const;

/** Fixed seed for deterministic rendering. */
const SEED = 42;

/**
 * Minimum features required per render to consider the sample valid.
 * A failed feature count triggers a test failure before the aspect check.
 */
const MIN_FEATURES = 4;

/**
 * Aspect-ratio tolerance for the pulsing-dot-grid median measurement.
 *
 * The UV-normalisation bug produces aspect ratios of ~1.9 on 1200×630 and
 * ~0.53 on 630×1200 — far above this bound.  The bound is generous enough
 * to absorb the ±1 px FWHM discretisation error on dots of ~11 px radius
 * (800×800, default gridDensity=18) while still catching the bug.
 *
 * Using the *median* rather than per-cell assertions suppresses the noise
 * that would occur on dots rendered near their minimum pulse size.
 */
const GRID_MEDIAN_TOLERANCE = 0.10; // ±10 % — bug produces ~89–47 % deviation

/**
 * Aspect-ratio tolerance for ctx.arc() patterns.
 * ctx.arc() is geometrically exact; deviation is pure measurement noise.
 * The median over ≥4 samples of well-sized dots converges to within ~3–8 %
 * of 1.0 due to integer-pixel FWHM discretisation.  A 12 % bound is a
 * comfortable regression guard: it is well above measurement noise but far
 * below the pulsing-dot-grid deformation (~89 % on 1200×630).
 */
const ARC_MEDIAN_TOLERANCE = 0.12;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildOptions(
  width: number,
  height: number,
  params?: Record<string, number>,
): PatternOptions {
  return {
    width,
    height,
    rand: createRandom(SEED),
    colorScheme: TEST_SCHEME,
    zoom: 1,
    params,
  };
}

function renderPattern(
  patternName: string,
  width: number,
  height: number,
  params?: Record<string, number>,
): { data: Uint8ClampedArray; bgR: number; bgG: number; bgB: number } {
  const generator = patternsByName.get(patternName);
  if (!generator) throw new Error(`Pattern not found: ${patternName}`);

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  generator.generate(ctx, buildOptions(width, height, params));

  const bgHex = getRole(TEST_SCHEME, 'bg');
  const [bgR, bgG, bgB] = hexToRgb(bgHex);

  const rawCtx = canvas.getContext('2d');
  const { data } = rawCtx.getImageData(0, 0, width, height);
  return { data: data as unknown as Uint8ClampedArray, bgR, bgG, bgB };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('circle-pattern aspect-ratio invariance', () => {
  // ── pulsing-dot-grid: direct grid-based measurement ─────────────────────
  // This pattern is KNOWN TO FAIL TODAY due to asymmetric UV normalisation:
  //   sx = (x / width)  * gridDensity
  //   sy = (y / height) * gridDensity
  // On a non-square canvas the x-radius and y-radius in pixels differ by the
  // width:height ratio, producing clearly elliptical dots.
  describe('pulsing-dot-grid (direct grid measurement)', () => {
    const GRID_DENSITY = 18; // default gridDensity param

    for (const vp of VIEWPORTS) {
      it(`pulsing-dot-grid — ${vp.label}: ≥${MIN_FEATURES} grid cells sampled, median aspect within ±${GRID_MEDIAN_TOLERANCE * 100} %`, () => {
        const { data, bgR, bgG, bgB } = renderPattern('pulsing-dot-grid', vp.width, vp.height);

        const measurements = sampleDotsAtGrid(data, vp.width, vp.height, {
          bgR,
          bgG,
          bgB,
          gridDensity: GRID_DENSITY,
          edgeCells: 2, // skip outermost 2 cells each side to avoid partial dots
          maxExtent: 80,
        });

        expect(
          measurements.length,
          `pulsing-dot-grid at ${vp.label}: expected ≥${MIN_FEATURES} grid cells with detectable signal, got ${measurements.length}`,
        ).toBeGreaterThanOrEqual(MIN_FEATURES);

        // Use the median aspect ratio over all sampled cells.  The bug produces
        // a SYSTEMATIC deformation (all cells in a viewport have the same
        // width:height ratio), so the median clearly reflects the deformation.
        // The median also suppresses the ±1 px FWHM noise on individual dots.
        const ratios = measurements.map((m) => m.aspectRatio);
        const med = median(ratios);
        const dev = Math.abs(med - 1.0);

        expect(
          dev,
          `pulsing-dot-grid at ${vp.label}: median aspect ratio ${med.toFixed(3)} ` +
            `(deviation ${dev.toFixed(3)} > ${GRID_MEDIAN_TOLERANCE}) ` +
            `over ${measurements.length} cells`,
        ).toBeLessThanOrEqual(GRID_MEDIAN_TOLERANCE);
      });
    }
  });

  // ── ctx.arc() dot patterns: median-aspect measurement ────────────────────
  // These patterns draw filled circles via ctx.arc() and are always circular
  // by construction.  The test guards against future regressions (e.g. an
  // inadvertent coordinate transform or asymmetric UV normalisation).
  //
  // The median aspect ratio over ≥MIN_FEATURES samples is asserted to be
  // within ARC_MEDIAN_TOLERANCE of 1.0.  Using the median (not per-feature
  // assertions) suppresses the ~8 % quantisation noise of small-dot FWHM
  // measurements while still catching large systematic deformations.
  describe('ctx.arc() dot patterns (median aspect ratio)', () => {
    const ARC_PATTERNS: Array<{ name: string; params?: Record<string, number> }> = [
      // Force maximum dot spacing so individual dots are ≥18 px wide and the
      // FWHM measurement has ≤6 % discretisation error.
      { name: 'halftone', params: { dotSpacing: 20 } },
      // halftone-pulse was unified into halftone (pgen#2055 batch 2); the halftone
      // entry above already covers the same dot-drawing code path.
      // stipple: also pin maxDotRatio to the default (0.45) so dots stay ≥FWHM
      // 10 px. Seed-randomize-all (pgen#3469) now varies maxDotRatio, and at this
      // fixed seed it can land at 0.2 → ~8 px dots the blob sampler drops. This
      // only pins render GEOMETRY (like dotSpacing above); the circularity being
      // measured is unaffected (ctx.arc() dots are exact circles at any radius).
      { name: 'stipple', params: { dotSpacing: 20, maxDotRatio: 0.45 } },
      // phyllotaxis was REMOVED here. Epic pgen#2522 upgraded it in-place to an
      // animated GPU pattern: it now renders a continuous per-pixel nearest-seed
      // field (hard-edged flat-topped discs via putImageData) instead of discrete
      // ctx.arc() circles. The local-maxima blob sampler needs a single
      // Gaussian-like peak per dot and finds 0 features in flat-topped multi-color
      // discs, so the old static-dot aspect contract no longer applies. The
      // pattern's render + aspect-invariance is now covered by
      // phyllotaxis-animated.test.ts.
    ];

    for (const { name, params } of ARC_PATTERNS) {
      describe(name, () => {
        for (const vp of VIEWPORTS) {
          it(`${name} — ${vp.label}: ≥${MIN_FEATURES} dots detected, median aspect within ±${ARC_MEDIAN_TOLERANCE * 100} %`, () => {
            const { data, bgR, bgG, bgB } = renderPattern(name, vp.width, vp.height, params);

            const measurements = sampleDots(data, vp.width, vp.height, {
              bgR,
              bgG,
              bgB,
              thresholdFraction: 0.40,
              minSeparation: 15,
              edgeMargin: 20,
              maxExtent: 40,
              maxDots: 40,
              // Only consider dots ≥ 10 px wide in each direction (FWHM).
              // Smaller dots have ≥ 10 % FWHM discretisation noise from
              // integer-pixel measurement.
              minFwhm: 10,
            });

            expect(
              measurements.length,
              `${name} at ${vp.label}: expected ≥${MIN_FEATURES} detected dot features, got ${measurements.length}`,
            ).toBeGreaterThanOrEqual(MIN_FEATURES);

            const ratios = measurements.map((m) => m.aspectRatio);
            const med = median(ratios);
            const dev = Math.abs(med - 1.0);

            expect(
              dev,
              `${name} at ${vp.label}: median aspect ratio ${med.toFixed(3)} ` +
                `(deviation ${dev.toFixed(3)} > ${ARC_MEDIAN_TOLERANCE}) ` +
                `over ${measurements.length} samples`,
            ).toBeLessThanOrEqual(ARC_MEDIAN_TOLERANCE);
          });
        }
      });
    }
  });

  // ── STROKE_CIRCLE patterns: render-correctness only ───────────────────────
  // op-art draws concentric ring strokes; meander draws Greek-key lines with
  // optional accent dots.  Neither produces an isolated-dot field suitable for
  // the blob sampler.  Both use ctx.arc() which is geometrically invariant by
  // construction, so pixel-level aspect measurement is not needed.
  describe('STROKE_CIRCLE patterns — render-correctness across viewports', () => {
    const STROKE_PATTERNS = [
      { name: 'op-art', params: { shapeType: 0 } },
      { name: 'meander', params: { borderDecoration: 1 } },
    ];

    for (const { name, params } of STROKE_PATTERNS) {
      describe(name, () => {
        for (const vp of VIEWPORTS) {
          it(`${name} — ${vp.label}: renders without throwing and produces non-empty canvas`, () => {
            let result: ReturnType<typeof renderPattern> | undefined;
            expect(() => {
              result = renderPattern(name, vp.width, vp.height, params);
            }).not.toThrow();

            const { data } = result!;
            let nonEmpty = false;
            for (let i = 0; i < data.length; i += 4) {
              if (data[i] !== 0 || data[i + 1] !== 0 || data[i + 2] !== 0 || data[i + 3] !== 0) {
                nonEmpty = true;
                break;
              }
            }
            expect(nonEmpty, `${name} at ${vp.label}: canvas is empty`).toBe(true);
          });
        }
      });
    }
  });
});
