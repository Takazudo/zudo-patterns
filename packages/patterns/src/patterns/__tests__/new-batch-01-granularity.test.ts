/**
 * Pattern Granularity Refactor (pgen#2105) — New-batch 01: space-filling & fractal curves.
 *
 * Patterns (all B-log per the locked pgen#2095 table): hilbert-curve, dragon-curve,
 * gosper-curve, koch-snowflake-tiling, pinwheel-tiling.
 *
 * B-log mechanism: a NEW `granularity: true` slider (default 1, range 0.2–5,
 * step 0.05) replaces the former global `options.zoom`. The slider stores a LINEAR
 * value; the logarithmic detail response comes from the EXISTING in-code
 * `round(log2(granularity))` depth/order mapping and `sqrt(granularity)` line-width
 * / grid mapping. Do NOT add a second log transform on the slider value.
 *
 * Strategy (relational — no golden hashes, can't run pre-refactor code here):
 *   1. def-shape: granularity slider has granularity:true, default 1, range
 *      0.2–5, step 0.05.
 *   2. IS seed-randomized (pgen#3474): getEffectiveParams draws an in-range,
 *      seed-varying value (formerly pinned to 1).
 *   3. zoom-is-dead: render at zoom=1, zoom=0.3, zoom=3 → all equal (any live
 *      options.zoom read would diverge because zoom fed round(log2()) detail).
 *   4. granularity-is-live: granularity=1 !== granularity=3 (Δdetail = 2 levels).
 *   5. renders non-empty without throwing.
 *   6. distinct seeds differ (palette shuffle + color offset vary per seed).
 *
 * NOTE (pgen#3474): granularity now seed-randomizes, so an unparameterized render
 * draws a granularity value rather than pinning 1 — the default is no longer a
 * fixed zoom=1 form. The shared `two-color-render` / `scheme-mode-snapshots`
 * suites still form the regression net — do not delete those.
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
import { hilbertCurve } from '../hilbert-curve.js';
import { dragonCurve } from '../dragon-curve.js';
import { gosperCurve } from '../gosper-curve.js';
import { kochSnowflakeTiling } from '../koch-snowflake-tiling.js';
import { pinwheelTiling } from '../pinwheel-tiling.js';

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
function isNonEmpty(pattern: PatternGenerator, width: number, height: number): boolean {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  pattern.generate(ctx, {
    width,
    height,
    rand: createRandom(7),
    colorScheme: STUB_SCHEME,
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

interface Case {
  name: string;
  pattern: PatternGenerator;
  size: number;
}

const CASES: Case[] = [
  { name: 'hilbert-curve', pattern: hilbertCurve, size: 200 },
  { name: 'dragon-curve', pattern: dragonCurve, size: 200 },
  { name: 'gosper-curve', pattern: gosperCurve, size: 200 },
  { name: 'koch-snowflake-tiling', pattern: kochSnowflakeTiling, size: 200 },
  { name: 'pinwheel-tiling', pattern: pinwheelTiling, size: 200 },
];

for (const { name, pattern, size } of CASES) {
  describe(`${name} granularity (#2105, B-log)`, () => {
    it('has a granularity slider with correct shape (B-log M1)', () => {
      const def = (pattern.paramDefs ?? []).find((d) => d.key === 'granularity');
      expect(def).toBeDefined();
      expect(def?.type).toBe('slider');
      const s = def as SliderParamDef;
      expect(s.granularity).toBe(true);
      expect(s.defaultValue).toBe(1);
      expect(s.min).toBeCloseTo(0.2, 5);
      expect(s.max).toBeCloseTo(5, 5);
      expect(s.step).toBeCloseTo(0.05, 5);
    });

    it('granularity slider IS seed-randomized (getEffectiveParams draws a seed-varying value; #3474)', () => {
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

    it('renders non-empty', () => {
      expect(isNonEmpty(pattern, size, size)).toBe(true);
    });

    it('zoom is dead: render(zoom=1) === render(zoom=0.3) === render(zoom=3)', () => {
      const z1 = render(pattern, size, size, undefined, 1);
      const z03 = render(pattern, size, size, undefined, 0.3);
      const z3 = render(pattern, size, size, undefined, 3);
      expect(z03).toBe(z1);
      expect(z3).toBe(z1);
    });

    it('granularity is live: granularity=1 !== granularity=3', () => {
      // round(log2(1))=0 vs round(log2(3))=2 → +2 detail levels, always visible.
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
