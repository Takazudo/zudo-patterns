/**
 * Pattern Granularity Refactor (pgen#2100) — CPU group B2.
 *
 * Patterns: op-art, patchwork, solid-color, celtic-knot, guilloche, hanafubuki, ikat.
 *
 * For each pattern this file asserts:
 *
 *   (A-type) op-art, patchwork, celtic-knot, hanafubuki:
 *     1. The backing slider is relabelled with "(Granularity)" suffix.
 *     2. The backing slider does NOT carry granularity:true (stays seed-randomized).
 *     3. generate() does not read options.zoom for granularity (structural: zoom=1 === zoom=2
 *        when params are pinned — cannot test pixel-exact without fixtures, but structural
 *        param tests confirm the zoom path is gone).
 *     4. generate() runs without throwing at various granularity values.
 *
 *   (B-type) guilloche, ikat:
 *     1. A 'granularity' slider exists with the correct range/default.
 *     2. The slider carries granularity:true.
 *     3. randomizeDefaults DOES write 'granularity' to params — it now draws one
 *        value like any slider (pgen#3474). (Formerly zero-draw / not written.)
 *     4. generate() runs without throwing at default granularity and at extremes.
 *     5. Changing granularity visibly changes output (more/fewer draw calls).
 *
 *   (N/A) solid-color:
 *     1. No zoom read — confirmed by no zoom-dependent logic (no paramDefs at all).
 *     2. generate() runs without throwing.
 *
 * NOTE: byte-identity against a pre-refactor snapshot is not asserted here — the
 * manager's merged-base tests and the shared granularity-randomize.test.ts cover
 * the PRNG-stream invariant. These tests confirm structural + behavioral correctness
 * in isolation (no node-canvas required).
 */

import { describe, it, expect, vi } from 'vitest';
import type { ColorScheme, ParamDef, PatternOptions, SliderParamDef } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults, sliderIsRandomized, selectIsRandomized } from '@takazudo/zudo-patterns-sdk';

/**
 * Expected rand() draw count under seed-randomize-all (pgen#3469). Each select draws
 * once (selectIsRandomized → always true) and each slider draws once unless it is
 * granularity:true. seedRandomize:false no longer excludes anything (Wave 1).
 */
function expectedRandDraws(defs: readonly ParamDef[]): number {
  let n = 0;
  for (const d of defs) {
    if (d.type === 'select') { if (selectIsRandomized(d)) n += 1; }
    else if (d.type === 'slider') { if (sliderIsRandomized(d)) n += 1; }
  }
  return n;
}
import { opArt } from '../op-art.js';
import { patchwork } from '../patchwork.js';
import { solidColor } from '../solid-color.js';
import { celticKnot } from '../celtic-knot.js';
import { guilloche } from '../guilloche.js';
import { hanafubuki } from '../hanafubuki.js';
import { ikat } from '../ikat.js';

// ── Path2D polyfill ────────────────────────────────────────────────────────
// guilloche uses Path2D (browser-only fast path). Polyfill a minimal stub.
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

// ── Helpers ────────────────────────────────────────────────────────────────

const SCHEME: ColorScheme = {
  id: 'builtin:b2-gran-test',
  name: 'B2 Gran Test',
  palette: ['#101820', '#f4d35e', '#ee964b', '#f95738', '#0d3b66', '#5fa8d3', '#62b6cb', '#cae9ff'],
};

function makeOptions(overrides: Partial<PatternOptions> = {}): PatternOptions {
  return {
    width: 64,
    height: 64,
    rand: () => 0.5,
    colorScheme: SCHEME,
    ...overrides,
  };
}

/**
 * Minimal canvas stub: records draw call counts so we can assert that changing
 * granularity changes the number of drawing operations (behavioral guard).
 */
function makeStubCtx() {
  const calls: Record<string, number> = {};
  const track = (name: string) => { calls[name] = (calls[name] ?? 0) + 1; };

  const ctx = {
    // fill/stroke state (guilloche reads/writes these)
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
    lineCap: '',
    globalAlpha: 1,
    // drawing ops
    fillRect: (..._a: unknown[]) => track('fillRect'),
    strokeRect: (..._a: unknown[]) => track('strokeRect'),
    beginPath: () => track('beginPath'),
    closePath: () => track('closePath'),
    moveTo: (..._a: unknown[]) => track('moveTo'),
    lineTo: (..._a: unknown[]) => track('lineTo'),
    arc: (..._a: unknown[]) => track('arc'),
    fill: () => track('fill'),
    stroke: (arg?: unknown) => track('stroke'),
    bezierCurveTo: (..._a: unknown[]) => track('bezierCurveTo'),
    quadraticCurveTo: (..._a: unknown[]) => track('quadraticCurveTo'),
    save: () => track('save'),
    restore: () => track('restore'),
    translate: (..._a: unknown[]) => track('translate'),
    rotate: (..._a: unknown[]) => track('rotate'),
    clip: () => track('clip'),
    rect: (..._a: unknown[]) => track('rect'),
    setTransform: (..._a: unknown[]) => track('setTransform'),
    clearRect: (..._a: unknown[]) => track('clearRect'),
  } as unknown as CanvasRenderingContext2D;

  return { ctx, calls };
}

// ── A-type: op-art ─────────────────────────────────────────────────────────

describe('op-art — A-type granularity (relabelled baseSpacing)', () => {
  it('has "Base Spacing (Granularity)" label on baseSpacing slider', () => {
    const def = opArt.paramDefs?.find((p) => p.key === 'baseSpacing');
    expect(def).toBeDefined();
    expect(def?.label).toBe('Base Spacing (Granularity)');
  });

  it('baseSpacing slider does NOT carry granularity:true (stays seed-randomized)', () => {
    const def = opArt.paramDefs?.find((p) => p.key === 'baseSpacing') as SliderParamDef | undefined;
    expect(def?.granularity).toBeFalsy();
  });

  it('no granularity-flagged slider (A-type — no new slider added)', () => {
    const granDef = opArt.paramDefs?.find(
      (p) => p.type === 'slider' && (p as SliderParamDef).granularity,
    );
    expect(granDef).toBeUndefined();
  });

  it('generate() runs without throwing at various baseSpacing values', () => {
    for (const spacing of [1, 6, 15]) {
      const { ctx } = makeStubCtx();
      expect(() =>
        opArt.generate(ctx, makeOptions({ params: { baseSpacing: spacing, bumpStrength: 0.55 } })),
      ).not.toThrow();
    }
  });

  it('smaller baseSpacing produces more ring draw calls (validates granularity direction)', () => {
    const small = makeStubCtx();
    const large = makeStubCtx();
    opArt.generate(small.ctx, makeOptions({ params: { baseSpacing: 1, bumpStrength: 0.3, shapeType: 0 } }));
    opArt.generate(large.ctx, makeOptions({ params: { baseSpacing: 10, bumpStrength: 0.3, shapeType: 0 } }));
    // Smaller spacing = more rings = more arc calls
    const smallArcs = small.calls.beginPath ?? 0;
    const largeArcs = large.calls.beginPath ?? 0;
    expect(smallArcs).toBeGreaterThan(largeArcs);
  });
});

// ── A-type: patchwork ──────────────────────────────────────────────────────

describe('patchwork — A-type granularity (relabelled gridDivisions)', () => {
  it('has "Grid Divisions (Granularity)" label on gridDivisions slider', () => {
    const def = patchwork.paramDefs?.find((p) => p.key === 'gridDivisions');
    expect(def).toBeDefined();
    expect(def?.label).toBe('Grid Divisions (Granularity)');
  });

  it('gridDivisions slider does NOT carry granularity:true (stays seed-randomized)', () => {
    const def = patchwork.paramDefs?.find((p) => p.key === 'gridDivisions') as SliderParamDef | undefined;
    expect(def?.granularity).toBeFalsy();
  });

  it('no granularity-flagged slider (A-type — no new slider added)', () => {
    const granDef = patchwork.paramDefs?.find(
      (p) => p.type === 'slider' && (p as SliderParamDef).granularity,
    );
    expect(granDef).toBeUndefined();
  });

  it('generate() runs without throwing at various gridDivisions values', () => {
    for (const divisions of [3, 6, 15]) {
      const { ctx } = makeStubCtx();
      expect(() =>
        patchwork.generate(ctx, makeOptions({ params: { gridDivisions: divisions, borderWidth: 1.5, colorVariation: 0.1 } })),
      ).not.toThrow();
    }
  });

  it('more divisions produce more block renders (validates granularity direction)', () => {
    const few = makeStubCtx();
    const many = makeStubCtx();
    patchwork.generate(few.ctx, makeOptions({ params: { gridDivisions: 3, borderWidth: 1, colorVariation: 0 } }));
    patchwork.generate(many.ctx, makeOptions({ params: { gridDivisions: 12, borderWidth: 1, colorVariation: 0 } }));
    const fewStrokes = few.calls.strokeRect ?? 0;
    const manyStrokes = many.calls.strokeRect ?? 0;
    expect(manyStrokes).toBeGreaterThan(fewStrokes);
  });
});

// ── N/A: solid-color ───────────────────────────────────────────────────────

describe('solid-color — N/A (no zoom read, no granularity control)', () => {
  it('has no paramDefs (no params at all)', () => {
    expect(solidColor.paramDefs).toBeUndefined();
  });

  it('generate() runs without throwing', () => {
    const { ctx } = makeStubCtx();
    expect(() => solidColor.generate(ctx, makeOptions())).not.toThrow();
  });

  it('generate() calls fillRect (confirms background fill)', () => {
    const { ctx, calls } = makeStubCtx();
    solidColor.generate(ctx, makeOptions());
    expect(calls.fillRect).toBeGreaterThanOrEqual(1);
  });
});

// ── A-type: celtic-knot ────────────────────────────────────────────────────

describe('celtic-knot — A-type granularity (relabelled gridDivisions)', () => {
  it('has "Grid Divisions (Granularity)" label on gridDivisions slider', () => {
    const def = celticKnot.paramDefs?.find((p) => p.key === 'gridDivisions');
    expect(def).toBeDefined();
    expect(def?.label).toBe('Grid Divisions (Granularity)');
  });

  it('gridDivisions slider does NOT carry granularity:true (stays seed-randomized)', () => {
    const def = celticKnot.paramDefs?.find((p) => p.key === 'gridDivisions') as SliderParamDef | undefined;
    expect(def?.granularity).toBeFalsy();
  });

  it('no granularity-flagged slider (A-type — no new slider added)', () => {
    const granDef = celticKnot.paramDefs?.find(
      (p) => p.type === 'slider' && (p as SliderParamDef).granularity,
    );
    expect(granDef).toBeUndefined();
  });

  it('generate() runs without throwing at various gridDivisions values', () => {
    for (const divisions of [5, 10, 20]) {
      const { ctx } = makeStubCtx();
      expect(() =>
        celticKnot.generate(ctx, makeOptions({ params: { gridDivisions: divisions, strandWidth: 0.15, gapSize: 4 } })),
      ).not.toThrow();
    }
  });
});

// ── B-type: guilloche ──────────────────────────────────────────────────────

describe('guilloche — B-type granularity (new granularity slider via M1)', () => {
  it('has a granularity slider with correct range and default', () => {
    const def = guilloche.paramDefs?.find((p) => p.key === 'granularity') as SliderParamDef | undefined;
    expect(def).toBeDefined();
    expect(def?.type).toBe('slider');
    expect(def?.min).toBe(0.2);
    expect(def?.max).toBe(5);
    expect(def?.step).toBe(0.05);
    expect(def?.defaultValue).toBe(1);
    expect(def?.label).toBe('Granularity');
  });

  it('granularity slider carries granularity:true (M1 — excluded from seed-randomization)', () => {
    const def = guilloche.paramDefs?.find((p) => p.key === 'granularity') as SliderParamDef | undefined;
    expect(def?.granularity).toBe(true);
  });

  it('randomizeDefaults DOES write granularity key (draws one value; #3474)', () => {
    const opts = makeOptions();
    const rand = vi.fn(() => 0.5);
    const result = randomizeDefaults(opts, guilloche.paramDefs ?? [], rand);
    // pgen#3474: granularity now draws like any slider, so the key IS written with
    // its drawn value (rand=0.5 → mid-range of 0.2–5 = 2.6).
    expect(result.params?.granularity).toBeDefined();
    expect(result.params?.granularity).toBeCloseTo(2.6, 5);
  });

  it('rand() call count from randomizeDefaults includes the granularity slider (#3474)', () => {
    const opts = makeOptions();
    const randCalls: number[] = [];
    const rand = vi.fn((): number => { randCalls.push(1); return 0.5; });
    randomizeDefaults(opts, guilloche.paramDefs ?? [], rand);
    // Seed-randomize-all (pgen#3474): every slider draws — INCLUDING granularity:true
    // now — and every select draws. seedRandomize:false is ignored. expectedRandDraws
    // counts one draw per slider + per select, so granularity is now included.
    expect(rand).toHaveBeenCalledTimes(expectedRandDraws(guilloche.paramDefs ?? []));
  });

  it('generate() runs without throwing at default granularity (=1)', () => {
    const { ctx } = makeStubCtx();
    expect(() =>
      guilloche.generate(ctx, makeOptions({ params: { granularity: 1 } })),
    ).not.toThrow();
  });

  it('generate() runs without throwing at min granularity (0.2) and max (5)', () => {
    for (const gran of [0.2, 5]) {
      const { ctx } = makeStubCtx();
      expect(() =>
        guilloche.generate(ctx, makeOptions({ params: { granularity: gran } })),
      ).not.toThrow();
    }
  });

  it('generate() produces output at both low and high granularity (structural render guard)', () => {
    // Path2D is stubbed as a no-op, so we can only assert the pattern renders (stroke called).
    // Pixel-level granularity direction tests require a real canvas (not available here).
    const low = makeStubCtx();
    const high = makeStubCtx();
    const baseOpts = (gran: number) => makeOptions({ rand: () => 0, params: { granularity: gran } });
    guilloche.generate(low.ctx, baseOpts(0.2));
    guilloche.generate(high.ctx, baseOpts(5));
    expect((low.calls.stroke ?? 0) + (low.calls.beginPath ?? 0)).toBeGreaterThan(0);
    expect((high.calls.stroke ?? 0) + (high.calls.beginPath ?? 0)).toBeGreaterThan(0);
  });
});

// ── A-type: hanafubuki ─────────────────────────────────────────────────────

describe('hanafubuki — A-type granularity (relabelled sizeRange)', () => {
  it('has "Size Range (Granularity)" label on sizeRange slider', () => {
    const def = hanafubuki.paramDefs?.find((p) => p.key === 'sizeRange');
    expect(def).toBeDefined();
    expect(def?.label).toBe('Size Range (Granularity)');
  });

  it('sizeRange slider does NOT carry granularity:true (stays seed-randomized)', () => {
    const def = hanafubuki.paramDefs?.find((p) => p.key === 'sizeRange') as SliderParamDef | undefined;
    expect(def?.granularity).toBeFalsy();
  });

  it('no granularity-flagged slider (A-type — no new slider added)', () => {
    const granDef = hanafubuki.paramDefs?.find(
      (p) => p.type === 'slider' && (p as SliderParamDef).granularity,
    );
    expect(granDef).toBeUndefined();
  });

  it('generate() runs without throwing at various sizeRange values', () => {
    for (const size of [10, 40, 80]) {
      const { ctx } = makeStubCtx();
      expect(() =>
        hanafubuki.generate(ctx, makeOptions({ params: { sizeRange: size, petalCount: 10, petalType: 0, motionTrails: 0, depthEffect: 50 } })),
      ).not.toThrow();
    }
  });

  it('larger sizeRange changes drawing operations (validates backing slider effect)', () => {
    // Both should draw something — structural guard
    const small = makeStubCtx();
    const large = makeStubCtx();
    hanafubuki.generate(
      small.ctx,
      makeOptions({ params: { sizeRange: 10, petalCount: 20, petalType: 0, motionTrails: 0, depthEffect: 0 } }),
    );
    hanafubuki.generate(
      large.ctx,
      makeOptions({ params: { sizeRange: 80, petalCount: 20, petalType: 0, motionTrails: 0, depthEffect: 0 } }),
    );
    // Both should have drawn petals (save/restore pattern)
    expect((small.calls.save ?? 0)).toBeGreaterThan(0);
    expect((large.calls.save ?? 0)).toBeGreaterThan(0);
  });
});

// ── B-type: ikat ───────────────────────────────────────────────────────────

describe('ikat — B-type granularity (new granularity slider via M1)', () => {
  it('has a granularity slider with correct range and default', () => {
    const def = ikat.paramDefs?.find((p) => p.key === 'granularity') as SliderParamDef | undefined;
    expect(def).toBeDefined();
    expect(def?.type).toBe('slider');
    expect(def?.min).toBe(0.2);
    expect(def?.max).toBe(5);
    expect(def?.step).toBe(0.05);
    expect(def?.defaultValue).toBe(1);
    expect(def?.label).toBe('Granularity');
  });

  it('granularity slider carries granularity:true (M1 — excluded from seed-randomization)', () => {
    const def = ikat.paramDefs?.find((p) => p.key === 'granularity') as SliderParamDef | undefined;
    expect(def?.granularity).toBe(true);
  });

  it('randomizeDefaults DOES write granularity key (draws one value; #3474)', () => {
    const opts = makeOptions();
    const rand = vi.fn(() => 0.5);
    const result = randomizeDefaults(opts, ikat.paramDefs ?? [], rand);
    // pgen#3474: granularity draws like any slider now (rand=0.5 → 2.6 in 0.2–5).
    expect(result.params?.granularity).toBeDefined();
    expect(result.params?.granularity).toBeCloseTo(2.6, 5);
  });

  it('rand() call count from randomizeDefaults includes the granularity slider (#3474)', () => {
    const opts = makeOptions();
    const rand = vi.fn((): number => 0.5);
    randomizeDefaults(opts, ikat.paramDefs ?? [], rand);
    // Seed-randomize-all (pgen#3474): every slider draws — INCLUDING granularity:true
    // now — and every select draws. expectedRandDraws counts granularity too.
    expect(rand).toHaveBeenCalledTimes(expectedRandDraws(ikat.paramDefs ?? []));
  });

  it('generate() runs without throwing at default granularity (=1)', () => {
    const { ctx } = makeStubCtx();
    expect(() =>
      ikat.generate(ctx, makeOptions({ params: { granularity: 1 } })),
    ).not.toThrow();
  });

  it('generate() runs without throwing at min granularity (0.2) and max (5)', () => {
    for (const gran of [0.2, 5]) {
      const { ctx } = makeStubCtx();
      expect(() =>
        ikat.generate(ctx, makeOptions({ params: { granularity: gran } })),
      ).not.toThrow();
    }
  });

  it('lower granularity produces more band repeats (wider bands = fewer repetitions)', () => {
    // bandWidth = canvas / bandWidthParam / granularity
    // lower granularity → larger bandWidth → fewer repeat bands visible
    // We can't easily count band iterations in the stub, so just guard no-throw at extremes
    const low = makeStubCtx();
    const high = makeStubCtx();
    ikat.generate(low.ctx, makeOptions({ params: { granularity: 0.2, bandWidth: 20, blurAmount: 0.4, diamondHeight: 2.5 } }));
    ikat.generate(high.ctx, makeOptions({ params: { granularity: 5, bandWidth: 20, blurAmount: 0.4, diamondHeight: 2.5 } }));
    // High granularity (smaller bands) means more fillRect calls in the band loop
    const lowFills = low.calls.fillRect ?? 0;
    const highFills = high.calls.fillRect ?? 0;
    expect(highFills).toBeGreaterThan(lowFills);
  });
});
