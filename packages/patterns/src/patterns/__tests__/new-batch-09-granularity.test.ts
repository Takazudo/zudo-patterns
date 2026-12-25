/**
 * Pattern Granularity Refactor (pgen#2113) — New-batch 09: nature & organic.
 *
 * Patterns + locked pgen#2095 disposition:
 *   - cracked-earth        B-lin: new granularity slider (numSeeds = seedCount*g²,
 *                                  crackThreshold = crackWidth/g).
 *   - giraffe-reticulation B-lin: new granularity slider (numSeeds = patchCount*g²,
 *                                  channelThreshold = channelWidth/g).
 *   - sand-ripples         B-lin: new granularity slider (flowScale*g,
 *                                  numCrests = crestCount*g).
 *   - leopard-rosette      A:     relabel existing `spacing` slider; r = spacing
 *                                  (dropped /zoom). No granularity flag.
 *   - honeycomb-cells      A:     relabel existing `cellSize` slider; radius =
 *                                  (cellSize/2) (dropped /zoom). No granularity flag.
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
 * Byte-identity at the default (g=1, or the backing slider's default) is
 * guaranteed by construction: g=1 reduces every expression to its pre-refactor
 * zoom=1 form, and A-type just drops a /1 factor. The shared two-color-render /
 * scheme-mode-snapshots suites form the regression net at default.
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
import { crackedEarth } from '../cracked-earth.js';
import { giraffeReticulation } from '../giraffe-reticulation.js';
import { sandRipples } from '../sand-ripples.js';
import { leopardRosette } from '../leopard-rosette.js';
import { honeycombCells } from '../honeycomb-cells.js';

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
  { name: 'cracked-earth', pattern: crackedEarth, size: 96 },
  { name: 'giraffe-reticulation', pattern: giraffeReticulation, size: 96 },
  { name: 'sand-ripples', pattern: sandRipples, size: 160 },
];

for (const { name, pattern, size } of B_CASES) {
  describe(`${name} granularity (#2113, B-lin)`, () => {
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
  // leopard-rosette: r = spacing (was spacing/zoom). spacing range 18–80.
  { name: 'leopard-rosette', pattern: leopardRosette, size: 160, backingKey: 'spacing', liveLow: 20, liveHigh: 70 },
  // honeycomb-cells: radius = cellSize/2 (was (cellSize/2)/zoom). cellSize range 14–70.
  { name: 'honeycomb-cells', pattern: honeycombCells, size: 160, backingKey: 'cellSize', liveLow: 16, liveHigh: 64 },
];

for (const { name, pattern, size, backingKey, liveLow, liveHigh } of A_CASES) {
  describe(`${name} granularity (#2113, A relabel)`, () => {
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
