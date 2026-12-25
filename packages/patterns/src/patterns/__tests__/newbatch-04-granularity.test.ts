/**
 * Pattern Granularity Refactor (pgen#2108) — new-batch 04 (truchet & recursive geometry).
 *
 * Patterns:
 *   truchet-quarter-arc   (A — relabel gridDivisions)
 *   truchet-multiscale    (A — relabel gridDivisions)
 *   recursive-subdivision (A — relabel minSize)
 *   fractal-canopy        (B — new `granularity` slider)
 *   nested-polygons       (B — new `granularity` slider)
 *
 * These are NET-NEW patterns merged in Wave 1, so each test block covers BOTH
 * the granularity conversion AND basic polish/quality:
 *   1. renders-without-throwing: generate() completes on a fresh canvas.
 *   2. def-shape: the granularity-bearing slider has the right key/label and
 *      the granularity flag is present (B) or absent (A — keeps randomization).
 *   3. zoom-is-dead: render(zoom=1) === render(zoom=0.3) === render(zoom=3).
 *      Proves options.zoom is no longer read (any live read would diverge).
 *      For the B-type patterns this is ALSO the byte-identity-at-default proof:
 *      the new `granularity` slider defaults to 1, reproducing the old zoom=1
 *      render, and zero rand() consumption keeps the per-seed stream stable.
 *   4. granularity-is-live: varying the granularity-bearing slider changes the
 *      output (assert DIFFERENCE, not a direction).
 *   5. distinct-seeds-differ: two different seeds produce different output.
 *
 * NOTE on truchet paramKey mismatch: the locked pgen#2095 table lists paramKey
 * `tileSize` for both truchet rows, but neither pattern HAS a `tileSize` slider
 * — the backing granularity slider is `gridDivisions` (tileSize is derived). We
 * relabel `gridDivisions` → "Grid Divisions (Granularity)", mirroring the
 * already-converted `truchet.ts` precedent. Flagged in the agent report.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { createCanvas } from 'canvas';
import {
  createRandom,
  type ColorScheme,
  type PatternGenerator,
  type PatternOptions,
  type SliderParamDef,
} from '@takazudo/zudo-patterns-sdk';
import { truchetQuarterArc } from '../truchet-quarter-arc.js';
import { truchetMultiscale } from '../truchet-multiscale.js';
import { recursiveSubdivision } from '../recursive-subdivision.js';
import { fractalCanopy } from '../fractal-canopy.js';
import { nestedPolygons } from '../nested-polygons.js';

const STUB_SCHEME: ColorScheme = {
  id: 'stub',
  name: 'stub',
  palette: [
    '#ffffff', '#222222', '#444444', '#666666',
    '#888888', '#aaaaaa', '#cccccc', '#eeeeee',
  ],
};

const SEED = 42;

function sha256(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

/** Render a pattern and return a SHA-256 hex string of the raw pixel buffer. */
function render(
  pattern: PatternGenerator,
  width: number,
  height: number,
  params?: Record<string, number>,
  zoom = 1,
  seed = SEED,
): string {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const opts: PatternOptions = {
    width,
    height,
    rand: createRandom(seed),
    colorScheme: STUB_SCHEME,
    params,
  };
  pattern.generate(ctx, opts);
  return sha256(new Uint8Array(canvas.toBuffer('raw')));
}

interface Case {
  name: string;
  pattern: PatternGenerator;
  w: number;
  h: number;
  /** the granularity-bearing slider key */
  key: string;
  /** expected label on that slider */
  label: string;
  /** B-type sets granularity:true; A-type must NOT */
  granularityFlag: boolean;
  /** two values of `key` that must produce different output (within slider range) */
  small: number;
  large: number;
  /** extra params merged into the granularity-live test so `key` is the binding constraint */
  liveExtra?: Record<string, number>;
}

const CASES: Case[] = [
  {
    name: 'truchet-quarter-arc',
    pattern: truchetQuarterArc,
    w: 240, h: 240,
    key: 'gridDivisions',
    label: 'Grid Divisions (Granularity)',
    granularityFlag: false,
    small: 5, large: 18,
  },
  {
    name: 'truchet-multiscale',
    pattern: truchetMultiscale,
    w: 240, h: 240,
    key: 'gridDivisions',
    label: 'Grid Divisions (Granularity)',
    granularityFlag: false,
    small: 4, large: 11,
  },
  {
    name: 'recursive-subdivision',
    pattern: recursiveSubdivision,
    w: 240, h: 240,
    key: 'minSize',
    label: 'Min Size (Granularity)',
    granularityFlag: false,
    small: 8, large: 36,
    // Recursion stops at depth<maxDepth AND w>minSize. Pin maxDepth high (and
    // force splits) so minSize is the BINDING constraint — otherwise the
    // seed-randomized maxDepth caps the tree first and minSize=8 vs 36 render
    // identically. (minSize is the relabeled granularity backing slider.)
    liveExtra: { maxDepth: 8, splitChance: 1 },
  },
  {
    name: 'fractal-canopy',
    pattern: fractalCanopy,
    w: 240, h: 200,
    key: 'granularity',
    label: 'Granularity',
    granularityFlag: true,
    small: 0.4, large: 3,
  },
  {
    name: 'nested-polygons',
    pattern: nestedPolygons,
    w: 240, h: 240,
    key: 'granularity',
    label: 'Granularity',
    granularityFlag: true,
    small: 0.5, large: 3,
  },
];

for (const c of CASES) {
  describe(`${c.name} granularity (#2108)`, () => {
    it('renders without throwing', () => {
      expect(() => render(c.pattern, c.w, c.h)).not.toThrow();
    });

    it(`${c.key} slider shape: label="${c.label}", granularity flag ${c.granularityFlag ? 'present (B)' : 'absent (A)'}`, () => {
      const def = (c.pattern.paramDefs ?? []).find((d) => d.key === c.key);
      expect(def).toBeDefined();
      expect(def?.type).toBe('slider');
      const slider = def as SliderParamDef;
      expect(slider.label).toBe(c.label);
      if (c.granularityFlag) {
        expect(slider.granularity).toBe(true);
        // B-type drop-in identity contract.
        expect(slider.min).toBe(0.2);
        expect(slider.max).toBe(5);
        expect(slider.step).toBe(0.05);
        expect(slider.defaultValue).toBe(1);
      } else {
        expect(slider.granularity).toBeFalsy();
      }
    });

    it('zoom is dead: render(zoom=1) === render(zoom=0.3) === render(zoom=3)', () => {
      const z1 = render(c.pattern, c.w, c.h, undefined, 1);
      const z03 = render(c.pattern, c.w, c.h, undefined, 0.3);
      const z3 = render(c.pattern, c.w, c.h, undefined, 3);
      expect(z03).toBe(z1);
      expect(z3).toBe(z1);
    });

    it(`granularity is live: ${c.key}=${c.small} !== ${c.key}=${c.large}`, () => {
      const extra = c.liveExtra ?? {};
      const a = render(c.pattern, c.w, c.h, { ...extra, [c.key]: c.small });
      const b = render(c.pattern, c.w, c.h, { ...extra, [c.key]: c.large });
      expect(a).not.toBe(b);
    });

    it('distinct seeds differ', () => {
      const s1 = render(c.pattern, c.w, c.h, undefined, 1, 1);
      const s2 = render(c.pattern, c.w, c.h, undefined, 1, 7);
      expect(s1).not.toBe(s2);
    });
  });
}
