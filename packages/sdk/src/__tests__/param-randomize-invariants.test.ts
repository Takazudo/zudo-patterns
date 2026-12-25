/**
 * General draw/randomization invariants of `randomizeDefaults` /
 * `getEffectiveParams` (seed-randomize-all model, pgen#3468/pgen#3469/pgen#3474).
 *
 * Formerly `seed-randomize-flags.test.ts`: it exercised the per-param
 * `ParamDef.seedRandomize` opt-in/opt-out flag, which was dead code since
 * pgen#3468/pgen#3469 (`sliderIsRandomized`/`selectIsRandomized` always returned
 * `true`, ignoring it) and was deleted from the type entirely in pgen#3595. This
 * file keeps the invariants that were never actually about the flag — every
 * slider and select draws and seed-randomizes unconditionally, and the two
 * functions stay in lock-step (CPU `generate()` vs viewer `displayParams`).
 * The granularity-specific coverage that used to live here is in
 * `granularity-randomize.test.ts`.
 */
import { describe, it, expect } from 'vitest';
import { randomizeDefaults, getEffectiveParams } from '../randomize-defaults.js';
import type { ParamDef, PatternOptions } from '../types.js';

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function countingRand(seq: number[]): { fn: () => number; count: () => number } {
  let i = 0;
  return {
    fn: () => seq[i++ % seq.length],
    count: () => i,
  };
}

/** Wrap a counting rand into a createRandFn factory for getEffectiveParams. */
function makeFactory(seq: number[]): { factory: (seed: number) => () => number; count: () => number } {
  let i = 0;
  return {
    factory: (_seed: number) => () => seq[i++ % seq.length],
    count: () => i,
  };
}

const slider = (key: string, overrides?: Partial<ParamDef>): ParamDef => ({
  type: 'slider',
  key,
  label: key,
  min: 0,
  max: 10,
  step: 0.1,
  defaultValue: 5,
  ...overrides,
} as ParamDef);

const select = (key: string): ParamDef => ({
  type: 'select',
  key,
  label: key,
  options: [
    { value: 10, label: 'A' },
    { value: 20, label: 'B' },
    { value: 30, label: 'C' },
  ],
  defaultValue: 10,
} as ParamDef);

const emptyOptions: PatternOptions = { params: {} } as unknown as PatternOptions;

// ---------------------------------------------------------------------------
// Every slider draws and seed-randomizes
// ---------------------------------------------------------------------------

describe('every slider draws and seed-randomizes — randomizeDefaults', () => {
  it('consumes a draw for every slider', () => {
    const defs: ParamDef[] = [slider('a'), slider('b'), slider('c')];
    const r = countingRand([0.1, 0.2, 0.3]);
    randomizeDefaults(emptyOptions, defs, r.fn);
    expect(r.count()).toBe(3);
  });

  it('resolves to a randomized value, not defaultValue', () => {
    const defs: ParamDef[] = [slider('b')];
    const r = countingRand([0.9]); // pushes b to near-max
    const out = randomizeDefaults(emptyOptions, defs, r.fn);
    expect(Object.hasOwn(out.params ?? {}, 'b')).toBe(true);
    expect(out.params?.b).toBe(9); // min(0) + round((0+0.9*10)/0.1)*0.1
    expect(r.count()).toBe(1);
  });
});

describe('every slider draws and seed-randomizes — getEffectiveParams', () => {
  it('consumes a draw for every slider', () => {
    const defs: ParamDef[] = [slider('a'), slider('b'), slider('c')];
    const f = makeFactory([0.1, 0.2, 0.3]);
    getEffectiveParams(0, defs, f.factory);
    expect(f.count()).toBe(3);
  });

  it('returns a randomized value, not defaultValue', () => {
    const defs: ParamDef[] = [slider('b')];
    const f = makeFactory([0.9]);
    const out = getEffectiveParams(0, defs, f.factory);
    expect(out.b).toBe(9);
    expect(f.count()).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Select params draw and seed-randomize
// ---------------------------------------------------------------------------

describe('select params draw and seed-randomize — randomizeDefaults', () => {
  it('consumes ONE draw', () => {
    const defs: ParamDef[] = [select('mode')];
    const r = countingRand([0.5]);
    randomizeDefaults(emptyOptions, defs, r.fn);
    expect(r.count()).toBe(1);
  });

  it('picks an option deterministically from the draw', () => {
    const defs: ParamDef[] = [select('mode')];
    // Draw 0.0 → index 0 → value 10
    const r0 = countingRand([0.0]);
    const out0 = randomizeDefaults(emptyOptions, defs, r0.fn);
    expect(out0.params?.mode).toBe(10);

    // Draw 0.4 → floor(0.4*3) = 1 → value 20
    const r1 = countingRand([0.4]);
    const out1 = randomizeDefaults(emptyOptions, defs, r1.fn);
    expect(out1.params?.mode).toBe(20);

    // Draw 0.9 → floor(0.9*3) = 2 → value 30
    const r2 = countingRand([0.9]);
    const out2 = randomizeDefaults(emptyOptions, defs, r2.fn);
    expect(out2.params?.mode).toBe(30);
  });

  it('does NOT override user-set value but still consumes draw', () => {
    const defs: ParamDef[] = [select('mode')];
    const r = countingRand([0.9]); // would pick index 2 = value 30
    const opts: PatternOptions = { params: { mode: 10 } } as unknown as PatternOptions;
    const out = randomizeDefaults(opts, defs, r.fn);
    expect(out.params?.mode).toBe(10); // user value wins
    expect(r.count()).toBe(1); // draw still consumed for PRNG stability
  });
});

describe('select params draw and seed-randomize — getEffectiveParams', () => {
  it('consumes ONE draw and picks option', () => {
    const defs: ParamDef[] = [select('mode')];
    // draw = 0.4 → index 1 → value 20
    const f = makeFactory([0.4]);
    const out = getEffectiveParams(0, defs, f.factory);
    expect(out.mode).toBe(20);
    expect(f.count()).toBe(1);
  });

  it('respects keysToRandomize: omitted select → defaultValue, draw still consumed', () => {
    const defs: ParamDef[] = [slider('a'), select('mode')];
    // Only randomize 'a', not 'mode'.
    const f = makeFactory([0.5, 0.9]);
    const out = getEffectiveParams(0, defs, f.factory, ['a']);
    expect(out.mode).toBe(10); // defaultValue
    expect(f.count()).toBe(2); // both drew
  });

  it('deterministic: same seed → same option index', () => {
    const defs: ParamDef[] = [select('mode')];
    const f1 = makeFactory([0.7]);
    const f2 = makeFactory([0.7]);
    const out1 = getEffectiveParams(0, defs, f1.factory);
    const out2 = getEffectiveParams(0, defs, f2.factory);
    expect(out1.mode).toBe(out2.mode);
  });
});

// ---------------------------------------------------------------------------
// Mixed stream order — every def draws, in paramDefs order
// ---------------------------------------------------------------------------

describe('mixed stream order', () => {
  it('slider + select + slider + select → all 4 draw', () => {
    const defs: ParamDef[] = [
      slider('a'),   // draw 1
      select('m1'),  // draw 2
      slider('b'),   // draw 3
      select('m2'),  // draw 4
    ];
    const r = countingRand([0.1, 0.3, 0.9, 0.5]);
    const out = randomizeDefaults(emptyOptions, defs, r.fn);
    expect(r.count()).toBe(4);
    expect(out.params?.a).toBe(1);
    expect(out.params?.m1).toBe(10); // floor(0.3*3)=0 -> value 10
    expect(out.params?.b).toBe(9);
    expect(out.params?.m2).toBe(20); // floor(0.5*3)=1 -> value 20
  });

  it('getEffectiveParams: same 4-draw contract', () => {
    const defs: ParamDef[] = [slider('a'), select('m1'), slider('b'), select('m2')];
    const f = makeFactory([0.1, 0.3, 0.9, 0.5]);
    getEffectiveParams(0, defs, f.factory);
    expect(f.count()).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// randomizeDefaults explicit-list path — UNIFIED contract (prng-parity)
//
// keysToRandomize controls ONLY what lands in the result, NEVER what draws.
// Draws are consumed for ALL defs in paramDefs order, exactly like
// getEffectiveParams — so the CPU generate() path and the viewer/GPU
// displayParams path resolve identical values from the same seed.
// ---------------------------------------------------------------------------

describe('randomizeDefaults explicit-list path (unified draw contract)', () => {
  it('draws for ALL defs, writes only listed keys', () => {
    // Pattern like glass: 7 seed-randomized paramDefs, explicit list of 3.
    const defs: ParamDef[] = [
      slider('shapeCount'),
      slider('opacity'),
      slider('blurLayers'),
      slider('causticScale'),
      slider('causticAmount'),
      slider('noiseOffsetX'),
      slider('noiseOffsetY'),
    ];
    const staticKeys = ['shapeCount', 'opacity', 'blurLayers'];
    const r = countingRand([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7]);
    const out = randomizeDefaults(emptyOptions, defs, r.fn, staticKeys);
    expect(r.count()).toBe(7); // draws for every def
    // Only the listed keys land in params; the rest fall back to defaultValue.
    expect(Object.keys(out.params ?? {}).sort()).toEqual([...staticKeys].sort());
  });

  it('with keysToRandomize + a select: draws for all, writes listed only', () => {
    const defs: ParamDef[] = [slider('a'), select('mode'), slider('b')];
    // Explicit list names only 'a'. Draws for all 3 (a, mode, b), but
    // only 'a' is written.
    const r = countingRand([0.1, 0.2, 0.3]);
    const out = randomizeDefaults(emptyOptions, defs, r.fn, ['a']);
    expect(r.count()).toBe(3);
    expect(Object.hasOwn(out.params ?? {}, 'a')).toBe(true);
    expect(Object.hasOwn(out.params ?? {}, 'mode')).toBe(false);
    expect(Object.hasOwn(out.params ?? {}, 'b')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Cross-path parity (prng-parity-fix): randomizeDefaults vs getEffectiveParams
//
// Regression for the topographic colorRotation divergence: a seed-randomized
// SELECT that FOLLOWS unlisted seed-randomized sliders. Under the OLD
// explicit-list contract randomizeDefaults drew the select earlier in the
// stream than getEffectiveParams (which draws for every def), so the same seed
// produced a DIFFERENT select value on the CPU vs the viewer/GPU path.
// ---------------------------------------------------------------------------

describe('cross-path parity: explicit-list select after unlisted sliders', () => {
  // Mirrors topographic's shape: 3 listed sliders, 2 UNLISTED sliders, then a
  // select that IS listed, then an unlisted slider and an unlisted select.
  const buildDefs = (): ParamDef[] => [
    slider('noiseScale'),        // listed, draw #1
    slider('contourLevels'),     // listed, draw #2
    slider('octaves'),           // listed, draw #3
    slider('contourOffsetX'),    // UNLISTED, draw #4
    slider('contourOffsetY'),    // UNLISTED, draw #5
    select('colorRotation'),     // listed, draw #6
    slider('fbmGain'),           // UNLISTED, draw #7
    select('plainMode'),         // UNLISTED, draw #8
  ];
  const listed = ['noiseScale', 'contourLevels', 'octaves', 'colorRotation'];

  it('both paths resolve the SAME value for the trailing select from one seed', () => {
    // Same underlying PRNG sequence on both paths (createRandFn factory wraps
    // the identical sequence keyed off the seed, ignoring the seed value).
    const seq = [0.11, 0.27, 0.43, 0.61, 0.79, 0.92, 0.05, 0.55];

    const defsA = buildDefs();
    const r = countingRand(seq);
    const cpu = randomizeDefaults(emptyOptions, defsA, r.fn, listed);

    const defsB = buildDefs();
    const factory = (_seed: number) => {
      let i = 0;
      return () => seq[i++ % seq.length];
    };
    const viewer = getEffectiveParams(123, defsB, factory, listed);

    // colorRotation draw is #6 on BOTH paths → identical resolved value.
    expect(cpu.params?.colorRotation).toBe(viewer.colorRotation);
    // And it is NOT the default (proves the draw actually landed): seq[5]=0.92
    // → floor(0.92*3)=2 → option value 30.
    expect(viewer.colorRotation).toBe(30);
  });

  it('listed sliders also match across paths', () => {
    const seq = [0.11, 0.27, 0.43, 0.61, 0.79, 0.92, 0.05, 0.55];
    const r = countingRand(seq);
    const cpu = randomizeDefaults(emptyOptions, buildDefs(), r.fn, listed);
    const factory = (_seed: number) => {
      let i = 0;
      return () => seq[i++ % seq.length];
    };
    const viewer = getEffectiveParams(7, buildDefs(), factory, listed);
    for (const key of ['noiseScale', 'contourLevels', 'octaves']) {
      expect(cpu.params?.[key]).toBe(viewer[key]);
    }
  });

  it('unlisted defs (fbmGain, plainMode) take defaults on BOTH paths, though their draws still land elsewhere in the stream', () => {
    const seq = [0.11, 0.27, 0.43, 0.61, 0.79, 0.92, 0.05, 0.55];
    const r = countingRand(seq);
    const cpu = randomizeDefaults(emptyOptions, buildDefs(), r.fn, listed);
    const factory = (_seed: number) => {
      let i = 0;
      return () => seq[i++ % seq.length];
    };
    const viewer = getEffectiveParams(7, buildDefs(), factory, listed);
    expect(Object.hasOwn(cpu.params ?? {}, 'fbmGain')).toBe(false);
    expect(Object.hasOwn(cpu.params ?? {}, 'plainMode')).toBe(false);
    expect(viewer.fbmGain).toBe(5);    // slider defaultValue (draw consumed, not written)
    expect(viewer.plainMode).toBe(10); // select defaultValue (draw consumed, not written)
  });
});

// ---------------------------------------------------------------------------
// FIX-pin behavior: a user-set param (present in options.params) is skipped
// for writing but its draw is still consumed.
// ---------------------------------------------------------------------------

describe('FIX pin: user-set param in options.params is skipped but draw still consumed', () => {
  it('slider: user-set value wins, draw still consumed', () => {
    const defs: ParamDef[] = [slider('b')];
    const r = countingRand([0.9]); // would push b near-max if written
    const opts: PatternOptions = { params: { b: 2 } } as unknown as PatternOptions;
    const out = randomizeDefaults(opts, defs, r.fn);
    expect(out.params?.b).toBe(2); // user value wins
    expect(r.count()).toBe(1); // draw still consumed for PRNG stability
  });

  it('select: user-set value wins, draw still consumed', () => {
    const defs: ParamDef[] = [select('mode')];
    const r = countingRand([0.9]); // would pick index 2 = value 30 if written
    const opts: PatternOptions = { params: { mode: 20 } } as unknown as PatternOptions;
    const out = randomizeDefaults(opts, defs, r.fn);
    expect(out.params?.mode).toBe(20); // user value wins
    expect(r.count()).toBe(1); // draw still consumed
  });
});
