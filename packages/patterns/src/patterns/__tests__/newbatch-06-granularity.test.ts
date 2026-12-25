/**
 * Pattern Granularity Refactor (pgen#2110) — new-batch 06 (attractors, interference
 * & low-poly).
 *
 * These are NET-NEW patterns merged in Wave 1, so each block covers BOTH the
 * granularity conversion AND basic polish/quality. Two dispositions per the
 * locked pgen#2095 table:
 *
 *   B-geo (new `granularity: true` "Scale" slider, default 1, range 0.2–5,
 *          step 0.05; former global zoom → camera scale):
 *     clifford-attractor, de-jong-attractor.
 *   A (relabel existing seed-randomized backing slider, NO granularity flag;
 *      dropped the `*zoom` / `/zoom` factor):
 *     superformula        → tileCount  "Tile Count (Granularity)"
 *     quasicrystal-interference → frequency "Frequency (Granularity)"
 *     low-poly-delaunay   → cellSize   "Cell Size (Granularity)"
 *
 * Strategy (relational — no golden hashes; pre-refactor code can't run here and
 * byte-identity to pre-refactor is NOT required for net-new patterns):
 *   1. def-shape per disposition.
 *   2. B-geo: granularity slider IS seed-randomized (pgen#3474 — getEffectiveParams
 *      draws an in-range, seed-varying "Scale"; formerly pinned to 1).
 *   3. renders non-empty without throwing (polish: no blank/collapsed output).
 *      NOTE (pgen#3474): the B-geo non-empty check pins Scale=1 — a seed-drawn Scale
 *      can legitimately zoom the fitted attractor cloud out of frame.
 *   4. zoom-is-dead: render(zoom=1) === render(zoom=0.3) === render(zoom=3).
 *      Any surviving options.zoom read would diverge.
 *   5. granularity-is-live: the granularity-bearing param changes the output.
 *   6. distinct seeds differ.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { createCanvas } from 'canvas';
import {
  createRandom,
  getEffectiveParams,
  type ColorScheme,
  type PatternGenerator,
  type PatternOptions,
  type SliderParamDef,
} from '@takazudo/zudo-patterns-sdk';
import { cliffordAttractor } from '../clifford-attractor.js';
import { deJongAttractor } from '../de-jong-attractor.js';
import { superformula } from '../superformula.js';
import { quasicrystalInterference } from '../quasicrystal-interference.js';
import { lowPolyDelaunay } from '../low-poly-delaunay.js';

const STUB_SCHEME: ColorScheme = {
  id: 'stub',
  name: 'stub',
  palette: [
    '#ffffff', '#222222', '#444444', '#666666',
    '#888888', '#aaaaaa', '#cccccc', '#eeeeee',
  ],
};

function sha256(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

/** Render a pattern and return a SHA-256 hex of the raw pixel buffer. */
function render(
  pattern: PatternGenerator,
  width: number,
  height: number,
  params?: Record<string, number>,
  zoom = 1,
  seed = 42,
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

/** True if any pixel differs from the first (background) pixel — i.e. non-empty. */
function isNonEmpty(
  pattern: PatternGenerator,
  width: number,
  height: number,
  seed = 7,
  params?: Record<string, number>,
): boolean {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  pattern.generate(ctx, {
    width,
    height,
    rand: createRandom(seed),
    colorScheme: STUB_SCHEME,
    params,
  });
  const data = (ctx.getImageData(0, 0, width, height).data as unknown) as Uint8ClampedArray;
  const r0 = data[0];
  const g0 = data[1];
  const b0 = data[2];
  for (let i = 4; i < data.length; i += 4) {
    if (data[i] !== r0 || data[i + 1] !== g0 || data[i + 2] !== b0) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// B-geo: clifford-attractor, de-jong-attractor — new "Scale" granularity slider
// ---------------------------------------------------------------------------
interface GeoCase {
  name: string;
  pattern: PatternGenerator;
  size: number;
}

const GEO_CASES: GeoCase[] = [
  { name: 'clifford-attractor', pattern: cliffordAttractor, size: 96 },
  { name: 'de-jong-attractor', pattern: deJongAttractor, size: 96 },
];

for (const { name, pattern, size } of GEO_CASES) {
  describe(`${name} granularity (#2110, B-geo)`, () => {
    it('has a granularity "Scale" slider with correct shape (B-geo M1)', () => {
      const def = (pattern.paramDefs ?? []).find((d) => d.key === 'granularity');
      expect(def).toBeDefined();
      expect(def?.type).toBe('slider');
      const s = def as SliderParamDef;
      expect(s.label).toBe('Scale');
      expect(s.granularity).toBe(true);
      expect(s.defaultValue).toBe(1);
      expect(s.min).toBeCloseTo(0.2, 5);
      expect(s.max).toBeCloseTo(5, 5);
      expect(s.step).toBeCloseTo(0.05, 5);
    });

    it('granularity slider IS seed-randomized (getEffectiveParams draws a seed-varying "Scale"; #3474)', () => {
      const s = (pattern.paramDefs ?? []).find((d) => d.key === 'granularity') as SliderParamDef;
      const values = new Set<number>();
      for (const seed of [0, 1, 42, 999]) {
        const eff = getEffectiveParams(seed, pattern.paramDefs ?? [], createRandom);
        expect(eff.granularity).toBeGreaterThanOrEqual(s.min);
        expect(eff.granularity).toBeLessThanOrEqual(s.max);
        values.add(eff.granularity);
      }
      expect(values.size).toBeGreaterThan(1);
    });

    it('renders non-empty (no blank/collapsed orbit) at Scale=1 across several seeds', () => {
      // pgen#3474: granularity ("Scale") now seed-randomizes, and an unparameterized
      // render draws a Scale value — at extreme drawn Scales the camera can zoom
      // the fitted attractor cloud entirely out of frame (a legitimately blank
      // render, not a defect). Pin Scale=1 so this stays a genuine "the orbit
      // renders" guard rather than a test of the camera-zoom edge.
      for (const seed of [1, 2, 3, 42]) {
        expect(isNonEmpty(pattern, size, size, seed, { granularity: 1 })).toBe(true);
      }
    });

    it('zoom is dead: render(zoom=1) === render(zoom=0.3) === render(zoom=3)', () => {
      const z1 = render(pattern, size, size, undefined, 1);
      const z03 = render(pattern, size, size, undefined, 0.3);
      const z3 = render(pattern, size, size, undefined, 3);
      expect(z03).toBe(z1);
      expect(z3).toBe(z1);
    });

    it('granularity is live: Scale=1 !== Scale=3 (camera zoom on fitted cloud)', () => {
      const g1 = render(pattern, size, size, { granularity: 1 });
      const g3 = render(pattern, size, size, { granularity: 3 });
      expect(g1).not.toBe(g3);
    });

    it('distinct seeds produce different output', () => {
      const s1 = render(pattern, size, size, undefined, 1, 1);
      const s2 = render(pattern, size, size, undefined, 1, 2);
      expect(s1).not.toBe(s2);
    });
  });
}

// ---------------------------------------------------------------------------
// A-type: superformula, quasicrystal-interference, low-poly-delaunay
// ---------------------------------------------------------------------------
interface ACase {
  name: string;
  pattern: PatternGenerator;
  size: number;
  paramKey: string;
  label: string;
  small: number;
  large: number;
}

const A_CASES: ACase[] = [
  {
    name: 'superformula',
    pattern: superformula,
    size: 160,
    paramKey: 'tileCount',
    label: 'Tile Count (Granularity)',
    small: 1,
    large: 6,
  },
  {
    name: 'quasicrystal-interference',
    pattern: quasicrystalInterference,
    size: 96,
    paramKey: 'frequency',
    label: 'Frequency (Granularity)',
    small: 2,
    large: 18,
  },
  {
    name: 'low-poly-delaunay',
    pattern: lowPolyDelaunay,
    size: 160,
    paramKey: 'cellSize',
    label: 'Cell Size (Granularity)',
    small: 12,
    large: 64,
  },
];

for (const c of A_CASES) {
  describe(`${c.name} granularity (#2110, A-type)`, () => {
    it(`${c.paramKey} relabelled "${c.label}" with NO granularity flag (A-type keeps randomization)`, () => {
      const def = (c.pattern.paramDefs ?? []).find((d) => d.key === c.paramKey);
      expect(def).toBeDefined();
      expect(def?.type).toBe('slider');
      const s = def as SliderParamDef;
      expect(s.label).toBe(c.label);
      expect(s.granularity).toBeFalsy();
    });

    it('renders non-empty without throwing across several seeds', () => {
      for (const seed of [1, 2, 3, 42]) {
        expect(() => render(c.pattern, c.size, c.size, undefined, 1, seed)).not.toThrow();
        expect(isNonEmpty(c.pattern, c.size, c.size, seed)).toBe(true);
      }
    });

    it('zoom is dead: render(zoom=1) === render(zoom=0.3) === render(zoom=3)', () => {
      const z1 = render(c.pattern, c.size, c.size, undefined, 1);
      const z03 = render(c.pattern, c.size, c.size, undefined, 0.3);
      const z3 = render(c.pattern, c.size, c.size, undefined, 3);
      expect(z03).toBe(z1);
      expect(z3).toBe(z1);
    });

    it(`granularity is live: ${c.paramKey}=${c.small} !== ${c.paramKey}=${c.large}`, () => {
      const a = render(c.pattern, c.size, c.size, { [c.paramKey]: c.small });
      const b = render(c.pattern, c.size, c.size, { [c.paramKey]: c.large });
      expect(a).not.toBe(b);
    });

    it('distinct seeds produce different output', () => {
      const s1 = render(c.pattern, c.size, c.size, undefined, 1, 1);
      const s2 = render(c.pattern, c.size, c.size, undefined, 1, 2);
      expect(s1).not.toBe(s2);
    });
  });
}
