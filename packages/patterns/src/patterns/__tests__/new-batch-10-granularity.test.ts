/**
 * Pattern Granularity Refactor (pgen#2114) — New-batch 10: modern/digital & op-art.
 *
 * Patterns + locked pgen#2095 disposition:
 *   - bayer-dither      A:     relabel existing `cellSize` slider; cellSize is
 *                              the granularity control (dropped /zoom). No flag.
 *   - radial-burst      B-lin: new `granularity` slider; baseRadius = maxReach/g
 *                              AND hubR = .../g (both former /zoom reads folded).
 *   - voxel-iso-blocks  A:     relabel existing `gridDivisions` slider; tw =
 *                              max/gridDivisions (dropped /zoom). No flag.
 *   - contour-bands     A:     relabel existing `noiseScale` slider; noiseScale
 *                              drives the fbm field directly (dropped *zoom). No flag.
 *   - circuit-traces    A:     relabel existing `gridDivisions` slider; divisions =
 *                              round(gridDivisions) (dropped /zoom). No flag.
 *                              NOTE: locked-row paramKey said `divisions`; the real
 *                              code key is `gridDivisions` — using the real key.
 *
 * Strategy (relational — can't run pre-refactor code here):
 *   - B-type: granularity slider has granularity:true, default 1, range 0.2–5,
 *     step 0.05; IS seed-randomized (pgen#3474 — draws an in-range, seed-varying
 *     value); zoom is dead (render invariant under any options.zoom); granularity
 *     is live (g=1 !== g=3); distinct seeds differ.
 *   - A-type: NO granularity-flagged slider (the backing slider stays
 *     seed-randomized); zoom is dead; the relabelled backing slider is live;
 *     distinct seeds differ.
 *
 * Byte-identity vs the *pre-refactor zoom=1 render* holds by construction for the
 * pure granularity conversions: g=1 reduces every expression to its zoom=1 form,
 * and voxel/contour/circuit just drop a /1 (or *1) factor.
 *   CARVE-OUT: bayer-dither ALSO received a polish edit (pgen#2114) — the lo/hi tone
 *   pick was reworked so the two dither tones can never collide into a flat
 *   canvas. That changes bayer's rand→color mapping, so bayer's default render is
 *   NOT byte-identical to its pre-polish Wave-1 state (it IS still invariant under
 *   zoom, which is what these net-new patterns must prove — there is no stored
 *   pre-refactor baseline to diff against, so "zoom is dead" is the contract here).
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
import { bayerDither } from '../bayer-dither.js';
import { radialBurst } from '../radial-burst.js';
import { voxelIsoBlocks } from '../voxel-iso-blocks.js';
import { contourBands } from '../contour-bands.js';
import { circuitTraces } from '../circuit-traces.js';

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

/** True if any pixel differs from the first pixel — i.e. non-empty. */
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

// --- B-type (new `granularity: true` slider) -----------------------------

interface BCase {
  name: string;
  pattern: PatternGenerator;
  size: number;
}

const B_CASES: BCase[] = [
  { name: 'radial-burst', pattern: radialBurst, size: 160 },
];

for (const { name, pattern, size } of B_CASES) {
  describe(`${name} granularity (#2114, B-lin)`, () => {
    it('has a granularity slider with correct shape (B-lin M1)', () => {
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

// --- A-type (relabelled existing backing slider, NO flag) ----------------

interface ACase {
  name: string;
  pattern: PatternGenerator;
  size: number;
  /** The relabelled backing slider that now carries the granularity role. */
  backingKey: string;
  /** Two distinct values of the backing slider that must produce different output. */
  liveLow: number;
  liveHigh: number;
}

const A_CASES: ACase[] = [
  // bayer-dither: cellSize is the granularity control (was cellSize/zoom). range 2–14.
  { name: 'bayer-dither', pattern: bayerDither, size: 160, backingKey: 'cellSize', liveLow: 3, liveHigh: 12 },
  // voxel-iso-blocks: tw = max/gridDivisions (was .../zoom). range 5–22.
  { name: 'voxel-iso-blocks', pattern: voxelIsoBlocks, size: 160, backingKey: 'gridDivisions', liveLow: 6, liveHigh: 20 },
  // contour-bands: noiseScale drives fbm directly (was noiseScale*zoom). range 0.002–0.02.
  { name: 'contour-bands', pattern: contourBands, size: 96, backingKey: 'noiseScale', liveLow: 0.003, liveHigh: 0.018 },
  // circuit-traces: divisions = round(gridDivisions) (was baseDiv/zoom). range 8–28.
  { name: 'circuit-traces', pattern: circuitTraces, size: 160, backingKey: 'gridDivisions', liveLow: 10, liveHigh: 26 },
];

for (const { name, pattern, size, backingKey, liveLow, liveHigh } of A_CASES) {
  describe(`${name} granularity (#2114, A relabel)`, () => {
    it('does NOT add a granularity-flagged slider (A-type keeps backing slider randomized)', () => {
      const flagged = (pattern.paramDefs ?? []).filter(
        (d) => d.type === 'slider' && (d as SliderParamDef).granularity,
      );
      expect(flagged).toHaveLength(0);
    });

    it('exposes the relabelled backing slider as the granularity control', () => {
      const def = (pattern.paramDefs ?? []).find((d) => d.key === backingKey) as SliderParamDef | undefined;
      expect(def).toBeDefined();
      expect(def?.label).toContain('Granularity');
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

    it('backing granularity slider is live (low !== high)', () => {
      const lo = render(pattern, size, size, { [backingKey]: liveLow });
      const hi = render(pattern, size, size, { [backingKey]: liveHigh });
      expect(lo).not.toBe(hi);
    });

    it('distinct seeds produce different output', () => {
      const s1 = render(pattern, size, size, undefined, 1, 1);
      const s2 = render(pattern, size, size, undefined, 1, 2);
      expect(s1).not.toBe(s2);
    });
  });
}
