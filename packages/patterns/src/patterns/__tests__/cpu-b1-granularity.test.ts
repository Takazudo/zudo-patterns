/**
 * Pattern Granularity Refactor (pgen#2099) — CPU B1 group.
 *
 * Tests for: beta-flash (B-lin), chevron (A), crystal (B-lin), gradient (N/A),
 * herringbone (A), houndstooth (A), isometric (A).
 *
 * Strategy: relational tests — no golden hashes (can't run old code here).
 *   1. zoom-is-dead: render at zoom=1, zoom=0.3, zoom=3 → all equal.
 *      Proves options.zoom is no longer read (any live zoom read would diverge).
 *   2. granularity-is-live: vary the granularity control → output differs.
 *   3. def-shape: B-type sliders have granularity:true, default 1, range 0.2–5/step 0.05;
 *      A-type relabelled sliders have NO granularity flag.
 *   4. B-type never seed-randomized: getEffectiveParams returns defaultValue across seeds.
 *
 * Byte-identity at default granularity (1 for B, slider default for A) is
 * guaranteed by construction: the pattern computes `x / 1` or `x / gridDivisions`
 * exactly as before (`x / zoom` at zoom=1 = `x / 1`). The existing
 * `two-color-render.test.ts` and `scheme-mode-snapshots.test.ts` form the
 * regression net at default — do not delete those.
 *
 * NOTE on herringbone/isometric A-type: the locked table (pgen#2095) named paramKey
 * "brickWidth"/"cubeSize" after the *derived* quantity; the actual backing slider
 * is "gridDivisions" in both patterns (same code shape as voxel-iso-blocks which
 * the table correctly keyed gridDivisions). Key was kept as gridDivisions to avoid
 * orphaning saved compositions; label deviates from the table row. Flagged to
 * manager for adjudication at merge.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { createCanvas } from 'canvas';
import {
  createRandom,
  getEffectiveParams,
  type ColorScheme,
  type PatternOptions,
  type SliderParamDef,
} from '@takazudo/zudo-patterns-sdk';
import { betaFlash } from '../beta-flash.js';
import { chevron } from '../chevron.js';
import { crystal } from '../crystal.js';
import { gradient } from '../gradient.js';
import { herringbone } from '../herringbone.js';
import { houndstooth } from '../houndstooth.js';
import { isometric } from '../isometric.js';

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
  pattern: { generate: (ctx: CanvasRenderingContext2D, opts: PatternOptions) => void },
  width: number,
  height: number,
  params?: Record<string, number>,
  zoom = 1,
): string {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const opts: PatternOptions = {
    width,
    height,
    rand: createRandom(SEED),
    colorScheme: STUB_SCHEME,
    params,
  };
  pattern.generate(ctx, opts);
  return sha256(new Uint8Array(canvas.toBuffer('raw')));
}

// ──────────────────────────────────────────────────────────────────────────────
// beta-flash — B-lin
// ──────────────────────────────────────────────────────────────────────────────
describe('beta-flash granularity (#2099)', () => {
  it('has a granularity slider with correct shape (B-lin M1)', () => {
    const def = (betaFlash.paramDefs ?? []).find((d) => d.key === 'granularity');
    expect(def).toBeDefined();
    expect(def?.type).toBe('slider');
    const s = def as SliderParamDef;
    expect(s.granularity).toBe(true);
    expect(s.defaultValue).toBe(1);
    expect(s.min).toBeCloseTo(0.2, 5);
    expect(s.max).toBeCloseTo(5, 5);
    expect(s.step).toBeCloseTo(0.05, 5);
  });

  it('granularity slider IS seed-randomized (getEffectiveParams draws a varying value; #3474)', () => {
    // pgen#3474: granularity now draws one value like any slider. Assert it lands a
    // valid in-range value each seed AND that the drawn value actually varies
    // across seeds (proving it is no longer pinned to the defaultValue).
    const s = (betaFlash.paramDefs ?? []).find((d) => d.key === 'granularity') as SliderParamDef;
    const values = new Set<number>();
    for (const seed of [0, 1, 42, 999]) {
      const eff = getEffectiveParams(seed, betaFlash.paramDefs ?? [], createRandom);
      expect(eff.granularity).toBeGreaterThanOrEqual(s.min);
      expect(eff.granularity).toBeLessThanOrEqual(s.max);
      values.add(eff.granularity);
    }
    expect(values.size).toBeGreaterThan(1);
  });

  it('zoom is dead: render(zoom=1) === render(zoom=0.3) === render(zoom=3)', () => {
    const z1 = render(betaFlash, 200, 200, undefined, 1);
    const z03 = render(betaFlash, 200, 200, undefined, 0.3);
    const z3 = render(betaFlash, 200, 200, undefined, 3);
    expect(z03).toBe(z1);
    expect(z3).toBe(z1);
  });

  it('granularity is live: granularity=1 !== granularity=3', () => {
    const g1 = render(betaFlash, 200, 200, { granularity: 1 });
    const g3 = render(betaFlash, 200, 200, { granularity: 3 });
    expect(g1).not.toBe(g3);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// chevron — A (rowHeight relabelled)
// ──────────────────────────────────────────────────────────────────────────────
describe('chevron granularity (#2099)', () => {
  it('rowHeight label is "Row Height (Granularity)" and has NO granularity flag (A-type)', () => {
    const def = (chevron.paramDefs ?? []).find((d) => d.key === 'rowHeight');
    expect(def).toBeDefined();
    expect(def?.type).toBe('slider');
    expect((def as SliderParamDef).label).toBe('Row Height (Granularity)');
    expect((def as SliderParamDef).granularity).toBeFalsy();
  });

  it('zoom is dead: render(zoom=1) === render(zoom=0.3) === render(zoom=3)', () => {
    const z1 = render(chevron, 200, 200, undefined, 1);
    const z03 = render(chevron, 200, 200, undefined, 0.3);
    const z3 = render(chevron, 200, 200, undefined, 3);
    expect(z03).toBe(z1);
    expect(z3).toBe(z1);
  });

  it('rowHeight slider is live: rowHeight=4 !== rowHeight=30', () => {
    const rh4 = render(chevron, 200, 200, { rowHeight: 4 });
    const rh30 = render(chevron, 200, 200, { rowHeight: 30 });
    expect(rh4).not.toBe(rh30);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// crystal — B-lin (small canvas to keep scanline pass fast)
// ──────────────────────────────────────────────────────────────────────────────
describe('crystal granularity (#2099)', () => {
  it('has a granularity slider with correct shape (B-lin M1)', () => {
    const def = (crystal.paramDefs ?? []).find((d) => d.key === 'granularity');
    expect(def).toBeDefined();
    expect(def?.type).toBe('slider');
    const s = def as SliderParamDef;
    expect(s.granularity).toBe(true);
    expect(s.defaultValue).toBe(1);
    expect(s.min).toBeCloseTo(0.2, 5);
    expect(s.max).toBeCloseTo(5, 5);
    expect(s.step).toBeCloseTo(0.05, 5);
  });

  it('granularity slider IS seed-randomized (getEffectiveParams draws a varying value; #3474)', () => {
    const s = (crystal.paramDefs ?? []).find((d) => d.key === 'granularity') as SliderParamDef;
    const values = new Set<number>();
    for (const seed of [0, 1, 42, 999]) {
      const eff = getEffectiveParams(seed, crystal.paramDefs ?? [], createRandom);
      expect(eff.granularity).toBeGreaterThanOrEqual(s.min);
      expect(eff.granularity).toBeLessThanOrEqual(s.max);
      values.add(eff.granularity);
    }
    expect(values.size).toBeGreaterThan(1);
  });

  it('zoom is dead: render(zoom=1) === render(zoom=0.3) === render(zoom=3)', () => {
    // Use small canvas (100×100) — crystal has O(W*H*numSeeds) scanline pass
    const z1 = render(crystal, 100, 100, undefined, 1);
    const z03 = render(crystal, 100, 100, undefined, 0.3);
    const z3 = render(crystal, 100, 100, undefined, 3);
    expect(z03).toBe(z1);
    expect(z3).toBe(z1);
  });

  it('granularity is live: granularity=1 !== granularity=2', () => {
    const g1 = render(crystal, 100, 100, { granularity: 1 });
    const g2 = render(crystal, 100, 100, { granularity: 2 });
    expect(g1).not.toBe(g2);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// gradient — N/A (no zoom reads, no granularity control needed)
// ──────────────────────────────────────────────────────────────────────────────
describe('gradient granularity (#2099)', () => {
  it('has no granularity slider (N/A pattern)', () => {
    const def = (gradient.paramDefs ?? []).find((d) => d.key === 'granularity');
    expect(def).toBeUndefined();
  });

  it('zoom is inert: render(zoom=1) === render(zoom=0.3) === render(zoom=3)', () => {
    const z1 = render(gradient, 200, 200, undefined, 1);
    const z03 = render(gradient, 200, 200, undefined, 0.3);
    const z3 = render(gradient, 200, 200, undefined, 3);
    expect(z03).toBe(z1);
    expect(z3).toBe(z1);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// herringbone — A (gridDivisions relabelled; table named "brickWidth" — flagged)
// ──────────────────────────────────────────────────────────────────────────────
describe('herringbone granularity (#2099)', () => {
  it('gridDivisions label is "Grid Divisions (Granularity)" and has NO granularity flag (A-type)', () => {
    const def = (herringbone.paramDefs ?? []).find((d) => d.key === 'gridDivisions');
    expect(def).toBeDefined();
    expect(def?.type).toBe('slider');
    expect((def as SliderParamDef).label).toBe('Grid Divisions (Granularity)');
    expect((def as SliderParamDef).granularity).toBeFalsy();
  });

  it('zoom is dead: render(zoom=1) === render(zoom=0.3) === render(zoom=3)', () => {
    const z1 = render(herringbone, 200, 200, undefined, 1);
    const z03 = render(herringbone, 200, 200, undefined, 0.3);
    const z3 = render(herringbone, 200, 200, undefined, 3);
    expect(z03).toBe(z1);
    expect(z3).toBe(z1);
  });

  it('gridDivisions slider is live: divisions=5 !== divisions=20', () => {
    const d5 = render(herringbone, 200, 200, { gridDivisions: 5 });
    const d20 = render(herringbone, 200, 200, { gridDivisions: 20 });
    expect(d5).not.toBe(d20);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// houndstooth — A (cellSize relabelled)
// ──────────────────────────────────────────────────────────────────────────────
describe('houndstooth granularity (#2099)', () => {
  it('cellSize label is "Cell Size (Granularity)" and has NO granularity flag (A-type)', () => {
    const def = (houndstooth.paramDefs ?? []).find((d) => d.key === 'cellSize');
    expect(def).toBeDefined();
    expect(def?.type).toBe('slider');
    expect((def as SliderParamDef).label).toBe('Cell Size (Granularity)');
    expect((def as SliderParamDef).granularity).toBeFalsy();
  });

  it('zoom is dead: render(zoom=1) === render(zoom=0.3) === render(zoom=3)', () => {
    const z1 = render(houndstooth, 200, 200, undefined, 1);
    const z03 = render(houndstooth, 200, 200, undefined, 0.3);
    const z3 = render(houndstooth, 200, 200, undefined, 3);
    expect(z03).toBe(z1);
    expect(z3).toBe(z1);
  });

  it('cellSize slider is live: cellSize=10 !== cellSize=80', () => {
    const c10 = render(houndstooth, 200, 200, { cellSize: 10 });
    const c80 = render(houndstooth, 200, 200, { cellSize: 80 });
    expect(c10).not.toBe(c80);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// isometric — A (gridDivisions relabelled; table named "cubeSize" — flagged)
// ──────────────────────────────────────────────────────────────────────────────
describe('isometric granularity (#2099)', () => {
  it('gridDivisions label is "Grid Divisions (Granularity)" and has NO granularity flag (A-type)', () => {
    const def = (isometric.paramDefs ?? []).find((d) => d.key === 'gridDivisions');
    expect(def).toBeDefined();
    expect(def?.type).toBe('slider');
    expect((def as SliderParamDef).label).toBe('Grid Divisions (Granularity)');
    expect((def as SliderParamDef).granularity).toBeFalsy();
  });

  it('zoom is dead: render(zoom=1) === render(zoom=0.3) === render(zoom=3)', () => {
    const z1 = render(isometric, 200, 200, undefined, 1);
    const z03 = render(isometric, 200, 200, undefined, 0.3);
    const z3 = render(isometric, 200, 200, undefined, 3);
    expect(z03).toBe(z1);
    expect(z3).toBe(z1);
  });

  it('gridDivisions slider is live: divisions=6 !== divisions=30', () => {
    const d6 = render(isometric, 200, 200, { gridDivisions: 6 });
    const d30 = render(isometric, 200, 200, { gridDivisions: 30 });
    expect(d6).not.toBe(d30);
  });
});
