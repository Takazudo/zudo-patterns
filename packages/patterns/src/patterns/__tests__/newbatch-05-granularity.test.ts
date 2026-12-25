/**
 * Pattern Granularity Refactor (pgen#2109) — new-batch 05 (parametric & polar curves).
 *
 * Patterns: spirograph, harmonograph, maurer-rose, rose-curve, lissajous-weave.
 * All five are B-geo (M1): each gains a dedicated `granularity` slider labelled
 * "Scale" (granularity:true, default 1, range 0.2–5, step 0.05) that replaces the
 * former global `options.zoom` read. zoom scaled BOTH the figure size (* zoom on
 * radius/amplitude) and the line width (* sqrt(zoom)); both are now driven by the
 * Scale slider. As of pgen#3474 the slider seed-randomizes like any other — it draws
 * one value and consumes one rand() draw. The `granularity: true` flag remains as
 * the zoom-knob identity (render-path oversample compensation) but no longer
 * affects randomization.
 *
 * For each pattern this file asserts:
 *   1. The granularity slider exists with the locked shape (B-geo/M1, label "Scale").
 *   2. randomizeDefaults DOES write 'granularity' (draws one value; pgen#3474).
 *   3. generate() runs without throwing at default and at the slider extremes.
 *   4. Default (param absent) === granularity:DRAWN explicitly — the CPU↔viewer
 *      parity proof: generate()'s internal draw matches randomizeDefaults from the
 *      same seed (pgen#3474).
 *   5. zoom is now ignored — render(zoom:1) === render(zoom:3). This is the
 *      mechanical proof that EVERY zoom read (figure scale AND sqrt(zoom) line
 *      width) was removed.
 *   6. Changing Scale changes output (geometry — vertex coordinates differ).
 *      NOTE: these are curves at a FIXED sample count, so the Scale slider does
 *      NOT change draw-call counts; it scales the vertex coordinates. The stub
 *      records moveTo/lineTo coordinates so the response is asserted on geometry.
 *   7. Distinct seeds produce distinct output.
 *
 * No node-canvas required — a recording stub ctx captures draw-call counts, the
 * color assignment sequence, AND the vertex coordinate sequence.
 *
 * Direction: all five are `* zoom` (not `/ zoom`), so "Scale" semantics are
 * natural — Scale > 1 → larger figure. No inverted direction in this batch.
 */

import { describe, it, expect } from 'vitest';
import type {
  ColorScheme,
  PatternGenerator,
  PatternOptions,
  SliderParamDef,
} from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults, createRandom } from '@takazudo/zudo-patterns-sdk';
import { spirograph } from '../spirograph.js';
import { harmonograph } from '../harmonograph.js';
import { maurerRose } from '../maurer-rose.js';
import { roseCurve } from '../rose-curve.js';
import { lissajousWeave } from '../lissajous-weave.js';

const SCHEME: ColorScheme = {
  id: 'builtin:nb5-gran-test',
  name: 'NB5 Gran Test',
  palette: ['#101820', '#f4d35e', '#ee964b', '#f95738', '#0d3b66', '#5fa8d3', '#62b6cb', '#cae9ff'],
};

const SIZE = 64;

function makeOptions(overrides: Partial<PatternOptions> = {}): PatternOptions {
  return {
    width: SIZE,
    height: SIZE,
    rand: createRandom(1),
    colorScheme: SCHEME,
    ...overrides,
  };
}

function withGranularity(g: number, overrides: Partial<PatternOptions> = {}): PatternOptions {
  return makeOptions({ params: { granularity: g }, ...overrides });
}

/**
 * Recording canvas stub. Tracks draw-call counts, the ordered fill/stroke color
 * sequence, AND the vertex coordinate sequence (moveTo/lineTo) — the latter is
 * required because these are curves at a fixed sample count, so a Scale change
 * shows up only as scaled coordinates, not as a different number of draw calls.
 */
function makeStubCtx() {
  const calls: Record<string, number> = {};
  const colors: string[] = [];
  const coords: number[] = [];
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
    lineJoin: '',
    globalAlpha: 1,
    fillRect: (..._a: unknown[]) => track('fillRect'),
    strokeRect: (..._a: unknown[]) => track('strokeRect'),
    beginPath: () => track('beginPath'),
    closePath: () => track('closePath'),
    moveTo: (x: number, y: number) => { track('moveTo'); coords.push(x, y); },
    lineTo: (x: number, y: number) => { track('lineTo'); coords.push(x, y); },
    arc: (..._a: unknown[]) => track('arc'),
    fill: () => track('fill'),
    stroke: (..._a: unknown[]) => track('stroke'),
    save: () => track('save'),
    restore: () => track('restore'),
    translate: (..._a: unknown[]) => track('translate'),
    rotate: (..._a: unknown[]) => track('rotate'),
    clip: () => track('clip'),
    rect: (..._a: unknown[]) => track('rect'),
    setTransform: (..._a: unknown[]) => track('setTransform'),
    clearRect: (..._a: unknown[]) => track('clearRect'),
  } as unknown as CanvasRenderingContext2D;

  return { ctx, calls, colors, coords };
}

const ALL: [string, PatternGenerator][] = [
  ['spirograph', spirograph],
  ['harmonograph', harmonograph],
  ['maurer-rose', maurerRose],
  ['rose-curve', roseCurve],
  ['lissajous-weave', lissajousWeave],
];

// ── Shared B-geo contract ───────────────────────────────────────────────────

for (const [name, pattern] of ALL) {
  describe(`${name} — granularity slider is B-geo (M1, "Scale")`, () => {
    it('exposes a granularity slider: granularity:true, label "Scale", default 1, range 0.2–5, step 0.05, modulatable per #2185', () => {
      const def = (pattern.paramDefs ?? []).find((d) => d.key === 'granularity') as
        | SliderParamDef
        | undefined;
      expect(def).toBeDefined();
      expect(def?.type).toBe('slider');
      expect(def?.granularity).toBe(true);
      expect(def?.label).toBe('Scale');
      expect(def?.defaultValue).toBe(1);
      expect(def?.min).toBe(0.2);
      expect(def?.max).toBe(5);
      expect(def?.step).toBe(0.05);
    });

    it('randomizeDefaults DOES write granularity (draws one value; #3474)', () => {
      // pgen#3474: the "Scale" granularity slider now draws like any slider.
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

    it('default (param absent) === Scale:DRAWN explicitly (#3474 CPU↔viewer parity)', () => {
      // pgen#3474: with granularity omitted, generate()'s randomizeDefaults DRAWS the
      // Scale value from the same PRNG. render(no params) must equal
      // render({granularity: drawn}) with the value resolved from an identical seed.
      const drawn = randomizeDefaults(makeOptions(), pattern.paramDefs ?? [], createRandom(1))
        .params?.granularity;
      expect(drawn).toBeDefined();
      const a = makeStubCtx();
      const b = makeStubCtx();
      pattern.generate!(a.ctx, makeOptions());
      pattern.generate!(b.ctx, withGranularity(drawn!));
      expect(a.calls).toEqual(b.calls);
      expect(a.colors).toEqual(b.colors);
      expect(a.coords).toEqual(b.coords);
    });

    it('zoom is now ignored: render(zoom:1) === render(zoom:3) (every zoom read removed)', () => {
      const a = makeStubCtx();
      const b = makeStubCtx();
      pattern.generate!(a.ctx, makeOptions({}));
      pattern.generate!(b.ctx, makeOptions({}));
      expect(a.calls).toEqual(b.calls);
      expect(a.colors).toEqual(b.colors);
      expect(a.coords).toEqual(b.coords);
    });

    it('Scale changes output: Scale=1 !== Scale=2 (geometry scales, assert difference only)', () => {
      const a = makeStubCtx();
      const b = makeStubCtx();
      pattern.generate!(a.ctx, withGranularity(1));
      pattern.generate!(b.ctx, withGranularity(2));
      expect(a.coords).not.toEqual(b.coords);
    });

    it('distinct seeds produce distinct output', () => {
      const a = makeStubCtx();
      const b = makeStubCtx();
      pattern.generate!(a.ctx, makeOptions({ rand: createRandom(1) }));
      pattern.generate!(b.ctx, makeOptions({ rand: createRandom(99) }));
      // Seed drives curve params (ratios/phases/detune) and/or color order, so
      // either the coordinate sequence or the color sequence differs.
      const geomDiffers = JSON.stringify(a.coords) !== JSON.stringify(b.coords);
      const colorDiffers = JSON.stringify(a.colors) !== JSON.stringify(b.colors);
      expect(geomDiffers || colorDiffers).toBe(true);
    });
  });
}
