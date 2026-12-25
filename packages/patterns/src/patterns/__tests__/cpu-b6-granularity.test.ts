/**
 * Pattern Granularity Refactor (pgen#2104) — CPU group B6.
 *
 * Patterns:
 *   reaction-diffusion (A — gridSize relabelled)
 *   voronoi            (B-lin — new granularity slider)
 *   wood-block         (B-lin — new granularity slider)
 *   worley             (A — cellSize relabelled)
 *
 * Test strategy (relational — no golden hashes; pre-refactor code not
 * available in this worktree):
 *
 *   (z) zoom-is-dead: render(zoom=1) === render(zoom=0.3) === render(zoom=3).
 *       Both A and B patterns must satisfy this — the core signal that
 *       options.zoom is no longer read for granularity.
 *
 *   (d) B-type: render(no params) === render({granularity: seed-drawn value}).
 *       Granularity seed-randomizes now (pgen#3474), so render(no params) draws it;
 *       the drawn value must equal the viewer's getEffectiveParams value (parity).
 *
 *   (g) B-type: render({granularity:1}) !== render({granularity:2}).
 *       Verifies the granularity slider actually drives the pattern.
 *
 *   (s) B-type def-shape: granularity:true, min 0.2, max 5, step 0.05, default 1.
 *
 *   (r) B-type IS seed-randomized (pgen#3474): getEffectiveParams draws an in-range,
 *       seed-varying value (formerly pinned to 1).
 *
 *   (a) A-type backing slider changes output (regression guard).
 *
 *   (n) A-type: no granularity-flagged slider present.
 *
 * Performance note:
 *   - reaction-diffusion: pin iterations=500, use 60×60 canvas to stay fast.
 *   - voronoi/worley: use 80×80 canvas; granularity test at 1 vs 2 (not 5).
 *   - wood-block: use 80×80 canvas.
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
import { reactionDiffusion } from '../reaction-diffusion.js';
import { voronoi } from '../voronoi.js';
import { woodBlock } from '../wood-block.js';
import { worley } from '../worley.js';

// ── Helpers ────────────────────────────────────────────────────────────────

const SCHEME: ColorScheme = {
  id: 'builtin:test-cpu-b6',
  name: 'Test CPU B6',
  palette: [
    '#1a1a2e',
    '#16213e',
    '#0f3460',
    '#e94560',
    '#533483',
    '#2b9ced',
    '#2ecc71',
    '#f39c12',
  ],
};

const SEED = 42;

function sha256(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

type PatternFn = { generate: (ctx: CanvasRenderingContext2D, opts: PatternOptions) => void };

function render(
  pattern: PatternFn,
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
    colorScheme: SCHEME,
    params,
  };
  pattern.generate(ctx, opts);
  return sha256(new Uint8Array(canvas.toBuffer('raw')));
}

// ──────────────────────────────────────────────────────────────────────────────
// reaction-diffusion — A-type (gridSize relabelled)
// ──────────────────────────────────────────────────────────────────────────────
describe('reaction-diffusion granularity (#2104)', () => {
  // pin iterations for speed (simulation is O(iterations * gridW * gridH))
  const FAST = { iterations: 500 };
  const W = 60;
  const H = 60;

  it('(n) no granularity-flagged slider (A-type)', () => {
    const granDef = (reactionDiffusion.paramDefs ?? []).find(
      (p) => p.type === 'slider' && (p as SliderParamDef).granularity,
    );
    expect(granDef).toBeUndefined();
  });

  it('(n) gridSize slider has "Grid Size (Granularity)" label and no granularity flag', () => {
    const def = (reactionDiffusion.paramDefs ?? []).find((d) => d.key === 'gridSize');
    expect(def).toBeDefined();
    expect(def?.label).toBe('Grid Size (Granularity)');
    expect((def as SliderParamDef).granularity).toBeFalsy();
  });

  it('(z) zoom is dead: render(zoom=1) === render(zoom=0.3) === render(zoom=3)', () => {
    const z1  = render(reactionDiffusion, W, H, FAST, 1);
    const z03 = render(reactionDiffusion, W, H, FAST, 0.3);
    const z3  = render(reactionDiffusion, W, H, FAST, 3);
    expect(z03).toBe(z1);
    expect(z3).toBe(z1);
  });

  it('(a) gridSize slider is live: gridSize=40 !== gridSize=100', () => {
    const small = render(reactionDiffusion, W, H, { ...FAST, gridSize: 40 });
    const large = render(reactionDiffusion, W, H, { ...FAST, gridSize: 100 });
    expect(small).not.toBe(large);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// voronoi — B-lin (new granularity slider)
// ──────────────────────────────────────────────────────────────────────────────
describe('voronoi granularity (#2104)', () => {
  const W = 80;
  const H = 80;

  it('(s) has a granularity slider with correct shape (B-lin M1)', () => {
    const def = (voronoi.paramDefs ?? []).find((d) => d.key === 'granularity');
    expect(def).toBeDefined();
    expect(def?.type).toBe('slider');
    const s = def as SliderParamDef;
    expect(s.granularity).toBe(true);
    expect(s.defaultValue).toBe(1);
    expect(s.min).toBeCloseTo(0.2, 5);
    expect(s.max).toBeCloseTo(5, 5);
    expect(s.step).toBeCloseTo(0.05, 5);
    expect(s.label).toBe('Granularity');
  });

  it('(r) granularity slider IS seed-randomized (getEffectiveParams draws a seed-varying value; #3474)', () => {
    const s = (voronoi.paramDefs ?? []).find((d) => d.key === 'granularity') as SliderParamDef;
    const values = new Set<number>();
    for (const seed of [0, 1, 42, 999]) {
      const eff = getEffectiveParams(seed, voronoi.paramDefs ?? [], createRandom);
      expect(eff.granularity).toBeGreaterThanOrEqual(s.min);
      expect(eff.granularity).toBeLessThanOrEqual(s.max);
      values.add(eff.granularity);
    }
    expect(values.size).toBeGreaterThan(1);
  });

  it('(z) zoom is dead: render(zoom=1) === render(zoom=0.3) === render(zoom=3)', () => {
    const z1  = render(voronoi, W, H, undefined, 1);
    const z03 = render(voronoi, W, H, undefined, 0.3);
    const z3  = render(voronoi, W, H, undefined, 3);
    expect(z03).toBe(z1);
    expect(z3).toBe(z1);
  });

  it('(d) render(no params) === render({granularity: seed-drawn value}) — CPU↔viewer parity (#3474)', () => {
    // pgen#3474: granularity seed-randomizes now, so render(no params) draws it rather
    // than pinning 1. It must equal render({granularity: drawn}) with the drawn
    // value from the viewer's getEffectiveParams (same seed) — the parity proof.
    const drawn    = getEffectiveParams(SEED, voronoi.paramDefs ?? [], createRandom).granularity;
    const noParams = render(voronoi, W, H, undefined);
    const explicit = render(voronoi, W, H, { granularity: drawn });
    expect(explicit).toBe(noParams);
  });

  it('(g) granularity is live: granularity=1 !== granularity=2', () => {
    const g1 = render(voronoi, W, H, { granularity: 1 });
    const g2 = render(voronoi, W, H, { granularity: 2 });
    expect(g1).not.toBe(g2);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// wood-block — B-lin (new granularity slider)
// ──────────────────────────────────────────────────────────────────────────────
describe('wood-block granularity (#2104)', () => {
  const W = 80;
  const H = 80;

  it('(s) has a granularity slider with correct shape (B-lin M1)', () => {
    const def = (woodBlock.paramDefs ?? []).find((d) => d.key === 'granularity');
    expect(def).toBeDefined();
    expect(def?.type).toBe('slider');
    const s = def as SliderParamDef;
    expect(s.granularity).toBe(true);
    expect(s.defaultValue).toBe(1);
    expect(s.min).toBeCloseTo(0.2, 5);
    expect(s.max).toBeCloseTo(5, 5);
    expect(s.step).toBeCloseTo(0.05, 5);
    expect(s.label).toBe('Granularity');
  });

  it('(r) granularity slider IS seed-randomized (getEffectiveParams draws a seed-varying value; #3474)', () => {
    const s = (woodBlock.paramDefs ?? []).find((d) => d.key === 'granularity') as SliderParamDef;
    const values = new Set<number>();
    for (const seed of [0, 1, 42, 999]) {
      const eff = getEffectiveParams(seed, woodBlock.paramDefs ?? [], createRandom);
      expect(eff.granularity).toBeGreaterThanOrEqual(s.min);
      expect(eff.granularity).toBeLessThanOrEqual(s.max);
      values.add(eff.granularity);
    }
    expect(values.size).toBeGreaterThan(1);
  });

  it('(z) zoom is dead: render(zoom=1) === render(zoom=0.3) === render(zoom=3)', () => {
    const z1  = render(woodBlock, W, H, undefined, 1);
    const z03 = render(woodBlock, W, H, undefined, 0.3);
    const z3  = render(woodBlock, W, H, undefined, 3);
    expect(z03).toBe(z1);
    expect(z3).toBe(z1);
  });

  it('(d) render(no params) === render({granularity: seed-drawn value}) — CPU↔viewer parity (#3474)', () => {
    const drawn    = getEffectiveParams(SEED, woodBlock.paramDefs ?? [], createRandom).granularity;
    const noParams = render(woodBlock, W, H, undefined);
    const explicit = render(woodBlock, W, H, { granularity: drawn });
    expect(explicit).toBe(noParams);
  });

  it('(g) granularity is live: granularity=1 !== granularity=2', () => {
    const g1 = render(woodBlock, W, H, { granularity: 1 });
    const g2 = render(woodBlock, W, H, { granularity: 2 });
    expect(g1).not.toBe(g2);
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// worley — A-type (cellSize relabelled)
// ──────────────────────────────────────────────────────────────────────────────
describe('worley granularity (#2104)', () => {
  const W = 80;
  const H = 80;

  it('(n) no granularity-flagged slider (A-type)', () => {
    const granDef = (worley.paramDefs ?? []).find(
      (p) => p.type === 'slider' && (p as SliderParamDef).granularity,
    );
    expect(granDef).toBeUndefined();
  });

  it('(n) cellSize slider has "Cell Size (Granularity)" label and no granularity flag', () => {
    const def = (worley.paramDefs ?? []).find((d) => d.key === 'cellSize');
    expect(def).toBeDefined();
    expect(def?.label).toBe('Cell Size (Granularity)');
    expect((def as SliderParamDef).granularity).toBeFalsy();
  });

  it('(z) zoom is dead: render(zoom=1) === render(zoom=0.3) === render(zoom=3)', () => {
    const z1  = render(worley, W, H, undefined, 1);
    const z03 = render(worley, W, H, undefined, 0.3);
    const z3  = render(worley, W, H, undefined, 3);
    expect(z03).toBe(z1);
    expect(z3).toBe(z1);
  });

  it('(a) cellSize slider is live: cellSize=20 !== cellSize=120', () => {
    const small = render(worley, W, H, { cellSize: 20 });
    const large = render(worley, W, H, { cellSize: 120 });
    expect(small).not.toBe(large);
  });
});
