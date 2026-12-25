/**
 * Pattern Granularity Refactor (pgen#2106) — new-batch 02 (aperiodic tilings & packing).
 *
 * Patterns: wang-tiles, sierpinski-carpet, apollonian-gasket, circle-packing, rep-tile.
 * All five are B-type (M1): each gains a dedicated `granularity` slider
 * (granularity:true, default 1, range 0.2–5, step 0.05) that replaces the former
 * global `options.zoom` read. As of pgen#3474 the slider seed-randomizes like any
 * other — it draws one value and consumes one rand() draw. The `granularity: true`
 * flag remains as the zoom-knob identity (render-path oversample compensation)
 * but no longer affects randomization.
 *
 * For each pattern this file asserts:
 *   1. The granularity slider exists with the locked shape (B-type/M1).
 *   2. randomizeDefaults DOES write 'granularity' (draws one value; pgen#3474).
 *   3. generate() runs without throwing at default and at the slider extremes.
 *   4. Default (param absent) === granularity:DRAWN explicitly — the CPU↔viewer
 *      parity proof: generate()'s internal draw for granularity matches the value
 *      randomizeDefaults resolves from the same seed (pgen#3474).
 *   5. Changing granularity changes output (draw-call count and/or geometry).
 *   6. Distinct seeds produce distinct output. NOTE: sierpinski-carpet,
 *      apollonian-gasket, and rep-tile have (near-)deterministic geometry — seeds
 *      differ essentially only in COLOR — so the seed-differ assertion captures
 *      the fillStyle/strokeStyle sequence, not draw-call counts.
 *
 * No node-canvas required — a recording stub ctx captures call counts + the
 * color assignment sequence.
 */

import { describe, it, expect } from 'vitest';
import type {
  ColorScheme,
  PatternGenerator,
  PatternOptions,
  SliderParamDef,
} from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults, createRandom } from '@takazudo/zudo-patterns-sdk';
import { wangTiles } from '../wang-tiles.js';
import { sierpinskiCarpet } from '../sierpinski-carpet.js';
import { apollonianGasket } from '../apollonian-gasket.js';
import { circlePacking } from '../circle-packing.js';
import { repTile } from '../rep-tile.js';

const SCHEME: ColorScheme = {
  id: 'builtin:nb2-gran-test',
  name: 'NB2 Gran Test',
  palette: ['#101820', '#f4d35e', '#ee964b', '#f95738', '#0d3b66', '#5fa8d3', '#62b6cb', '#cae9ff'],
};

function makeOptions(overrides: Partial<PatternOptions> = {}): PatternOptions {
  return {
    width: 64,
    height: 64,
    rand: createRandom(1),
    colorScheme: SCHEME,
    ...overrides,
  };
}

function withGranularity(g: number, overrides: Partial<PatternOptions> = {}): PatternOptions {
  return makeOptions({ params: { granularity: g }, ...overrides });
}

/**
 * Recording canvas stub. Tracks draw-call counts AND the ordered sequence of
 * fill/stroke color assignments (so seed-differ can be asserted by color for the
 * deterministic-geometry fractals).
 */
function makeStubCtx() {
  const calls: Record<string, number> = {};
  const colors: string[] = [];
  const track = (name: string) => { calls[name] = (calls[name] ?? 0) + 1; };

  let _fill = '';
  let _stroke = '';

  const ctx = {
    get fillStyle() { return _fill; },
    set fillStyle(v: string) { _fill = v; colors.push('f:' + v); },
    get strokeStyle() { return _stroke; },
    set strokeStyle(v: string) { _stroke = v; colors.push('s:' + v); },
    lineWidth: 0,
    lineCap: '',
    globalAlpha: 1,
    fillRect: (..._a: unknown[]) => track('fillRect'),
    strokeRect: (..._a: unknown[]) => track('strokeRect'),
    beginPath: () => track('beginPath'),
    closePath: () => track('closePath'),
    moveTo: (..._a: unknown[]) => track('moveTo'),
    lineTo: (..._a: unknown[]) => track('lineTo'),
    arc: (..._a: unknown[]) => track('arc'),
    fill: () => track('fill'),
    stroke: (..._a: unknown[]) => track('stroke'),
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

  return { ctx, calls, colors };
}

function totalDrawCalls(calls: Record<string, number>): number {
  return Object.values(calls).reduce((a, b) => a + b, 0);
}

/** Shared B-type assertions every pattern in this batch must satisfy. */
function assertBTypeContract(pattern: PatternGenerator, name: string): void {
  describe(`${name} — granularity slider is B-type (M1)`, () => {
    it('exposes a granularity slider: granularity:true, default 1, range 0.2–5, step 0.05, modulatable per #2185', () => {
      const def = (pattern.paramDefs ?? []).find((d) => d.key === 'granularity') as
        | SliderParamDef
        | undefined;
      expect(def).toBeDefined();
      expect(def?.type).toBe('slider');
      expect(def?.granularity).toBe(true);
      expect(def?.defaultValue).toBe(1);
      expect(def?.min).toBe(0.2);
      expect(def?.max).toBe(5);
      expect(def?.step).toBe(0.05);
    });

    it('randomizeDefaults DOES write granularity (draws one value; #3474)', () => {
      // pgen#3474: granularity now draws like any slider, so the key IS written.
      const s = (pattern.paramDefs ?? []).find((d) => d.key === 'granularity') as SliderParamDef;
      const opts = makeOptions();
      const out = randomizeDefaults(opts, pattern.paramDefs ?? [], opts.rand);
      expect(out.params?.granularity).toBeDefined();
      expect(out.params!.granularity).toBeGreaterThanOrEqual(s.min);
      expect(out.params!.granularity).toBeLessThanOrEqual(s.max);
    });

    it('generate() runs without throwing at default and at the slider extremes', () => {
      for (const g of [undefined, 0.2, 1, 5]) {
        const { ctx } = makeStubCtx();
        const opts = g === undefined ? makeOptions() : withGranularity(g);
        expect(() => pattern.generate!(ctx, opts)).not.toThrow();
      }
    });

    it('default (param absent) === granularity:DRAWN explicitly (#3474 CPU↔viewer parity)', () => {
      // pgen#3474: with granularity omitted, generate()'s randomizeDefaults DRAWS it
      // from the same PRNG. render(no params) must equal render({granularity: drawn})
      // where `drawn` is the value randomizeDefaults resolves from an identical seed.
      const drawn = randomizeDefaults(makeOptions(), pattern.paramDefs ?? [], createRandom(1))
        .params?.granularity;
      expect(drawn).toBeDefined();
      const a = makeStubCtx();
      const b = makeStubCtx();
      pattern.generate!(a.ctx, makeOptions());
      pattern.generate!(b.ctx, withGranularity(drawn!));
      expect(a.calls).toEqual(b.calls);
      expect(a.colors).toEqual(b.colors);
    });
  });
}

assertBTypeContract(wangTiles, 'wang-tiles');
assertBTypeContract(sierpinskiCarpet, 'sierpinski-carpet');
assertBTypeContract(apollonianGasket, 'apollonian-gasket');
assertBTypeContract(circlePacking, 'circle-packing');
assertBTypeContract(repTile, 'rep-tile');

// ── Per-pattern granularity-response + seed-differ ──────────────────────────

describe('wang-tiles — granularity response + seeds differ', () => {
  it('higher granularity → smaller tiles → more draw calls', () => {
    const coarse = makeStubCtx();
    const fine = makeStubCtx();
    wangTiles.generate!(coarse.ctx, withGranularity(0.5));
    wangTiles.generate!(fine.ctx, withGranularity(3));
    expect(totalDrawCalls(fine.calls)).toBeGreaterThan(totalDrawCalls(coarse.calls));
  });

  it('distinct seeds produce distinct output', () => {
    const a = makeStubCtx();
    const b = makeStubCtx();
    wangTiles.generate!(a.ctx, makeOptions({ rand: createRandom(1) }));
    wangTiles.generate!(b.ctx, makeOptions({ rand: createRandom(99) }));
    // Geometry + color both vary with seed (edge color grid is seed-driven).
    expect(a.colors).not.toEqual(b.colors);
  });
});

describe('sierpinski-carpet — granularity response + seeds differ (color-only)', () => {
  it('granularity changes the rendered carpet (slider is live)', () => {
    // sierpinski-carpet preserves the original `size = max(w,h) / zoom`
    // semantics (now `/ granularity`): a SMALLER granularity yields a LARGER
    // overall figure → more nested squares fit → more draw calls. (This
    // inherited direction — larger value = coarser — matches rep-tile and is
    // noted as a Wave-5 polish item; here we only assert the slider is live.)
    const coarse = makeStubCtx();
    const fine = makeStubCtx();
    sierpinskiCarpet.generate!(coarse.ctx, withGranularity(0.5));
    sierpinskiCarpet.generate!(fine.ctx, withGranularity(3));
    expect(totalDrawCalls(coarse.calls)).not.toBe(totalDrawCalls(fine.calls));
  });

  it('distinct seeds differ via color sequence (geometry pinned)', () => {
    // maxDepth/gutter/colorOffset are seed-randomized, so pin them to isolate the geometry;
    // the depth-keyed color shuffle still varies by seed → distinct color order.
    // colorOffset added in pgen#2461 as a seedRandomized select; must pin it too so the
    // only remaining free rand draw is the setupPatternRender shuffle.
    const pinned = { maxDepth: 4, gutter: 0, colorOffset: 0 };
    const a = makeStubCtx();
    const b = makeStubCtx();
    sierpinskiCarpet.generate!(a.ctx, makeOptions({ rand: createRandom(1), params: pinned }));
    sierpinskiCarpet.generate!(b.ctx, makeOptions({ rand: createRandom(99), params: pinned }));
    expect(a.calls).toEqual(b.calls);
    expect(a.colors).not.toEqual(b.colors);
  });
});

describe('apollonian-gasket — granularity response + seeds differ (color-only)', () => {
  it('higher granularity → smaller min radius → more circles', () => {
    const coarse = makeStubCtx();
    const fine = makeStubCtx();
    apollonianGasket.generate!(coarse.ctx, withGranularity(0.5));
    apollonianGasket.generate!(fine.ctx, withGranularity(3));
    expect(fine.calls.arc ?? 0).toBeGreaterThan(coarse.calls.arc ?? 0);
  });

  it('distinct seeds differ via color sequence (params pinned)', () => {
    // minRadius/lineWidth are seed-randomized + a ±2% center jitter; pin the
    // sliders to isolate the depth-keyed color shuffle, which varies by seed.
    const pinned = { minRadius: 2, lineWidth: 1 };
    const a = makeStubCtx();
    const b = makeStubCtx();
    apollonianGasket.generate!(a.ctx, makeOptions({ rand: createRandom(1), params: pinned }));
    apollonianGasket.generate!(b.ctx, makeOptions({ rand: createRandom(99), params: pinned }));
    expect(a.colors).not.toEqual(b.colors);
  });
});

describe('circle-packing — granularity response + seeds differ', () => {
  it('higher granularity → more candidates → more circles', () => {
    const coarse = makeStubCtx();
    const fine = makeStubCtx();
    circlePacking.generate!(coarse.ctx, withGranularity(0.5));
    circlePacking.generate!(fine.ctx, withGranularity(3));
    expect(fine.calls.arc ?? 0).toBeGreaterThan(coarse.calls.arc ?? 0);
  });

  it('distinct seeds produce distinct output (geometry + color seed-driven)', () => {
    const a = makeStubCtx();
    const b = makeStubCtx();
    circlePacking.generate!(a.ctx, makeOptions({ rand: createRandom(1) }));
    circlePacking.generate!(b.ctx, makeOptions({ rand: createRandom(99) }));
    expect(a.colors).not.toEqual(b.colors);
  });
});

describe('rep-tile — granularity response + seeds differ (color-only)', () => {
  it('granularity changes recursion depth (log mapping): output differs across extremes', () => {
    const coarse = makeStubCtx();
    const fine = makeStubCtx();
    // Pin maxDepth so neither extreme clamps to the sizeCap (=6 at 64×64): with
    // maxDepth=3, g=5 → round(3−log2(5))=1, g=0.2 → round(3+log2(5))=5. Note the
    // direction is INVERTED vs the rest of this batch (locked spec pgen#2095): higher
    // granularity = FEWER subdivisions = COARSER. Asserted as inequality only.
    const pin = (g: number) => makeOptions({ params: { granularity: g, maxDepth: 3 } });
    repTile.generate!(coarse.ctx, pin(0.2));
    repTile.generate!(fine.ctx, pin(5));
    expect(totalDrawCalls(fine.calls)).not.toBe(totalDrawCalls(coarse.calls));
  });

  it('distinct seeds differ via color sequence (geometry pinned)', () => {
    // maxDepth/gap are seed-randomized; pin them so geometry is fixed and only
    // the depth-keyed color shuffle varies by seed.
    const pinned = { maxDepth: 4, gap: 6 };
    const a = makeStubCtx();
    const b = makeStubCtx();
    repTile.generate!(a.ctx, makeOptions({ rand: createRandom(1), params: pinned }));
    repTile.generate!(b.ctx, makeOptions({ rand: createRandom(99), params: pinned }));
    expect(a.calls).toEqual(b.calls);
    expect(a.colors).not.toEqual(b.colors);
  });
});
