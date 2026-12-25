/**
 * Pattern Granularity Refactor (pgen#2095) → seed-randomize-all (pgen#3474).
 *
 * A `granularity: true` slider marks the per-pattern replacement for the retired
 * global "zoom" knob. Under pgen#3474 the last zero-draw exclusion was removed:
 * granularity now seed-randomizes like EVERY other slider — it consumes one
 * rand() draw, writes its drawn value into params, and varies by seed. The
 * `granularity: true` flag still MATTERS (it marks the render-path zoom knob via
 * getGranularityParamKey), but no longer changes randomization behavior.
 *
 * These tests pin the draw contract: adding a granularity slider consumes one
 * more draw (it is an ordinary seed-randomized slider), and the drawn value is
 * written and seed-dependent.
 */
import { describe, it, expect } from 'vitest';
import { randomizeDefaults, getEffectiveParams } from '../randomize-defaults.js';
import type { ParamDef, PatternOptions } from '../types.js';

const ordinary = (key: string): ParamDef => ({
  type: 'slider',
  key,
  label: key,
  min: 0,
  max: 10,
  step: 0.1,
  defaultValue: 5,
});

const granularitySlider = (): ParamDef => ({
  type: 'slider',
  key: 'granularity',
  label: 'Granularity',
  min: 0.2,
  max: 5,
  step: 0.05,
  defaultValue: 1,
  granularity: true,
});

/** A counting wrapper so we can assert how many rand() draws happened. */
function countingRand(seq: number[]): { fn: () => number; count: () => number } {
  let i = 0;
  return {
    fn: () => seq[i++ % seq.length],
    count: () => i,
  };
}

describe('granularity slider — randomizeDefaults', () => {
  it('consumes ONE rand() for the granularity slider (N+1 draws), like any slider (#3474)', () => {
    const withoutG: ParamDef[] = [ordinary('a'), ordinary('b'), ordinary('c')];
    const withG: ParamDef[] = [ordinary('a'), ordinary('b'), ordinary('c'), granularitySlider()];

    const r1 = countingRand([0.1, 0.2, 0.3, 0.4, 0.5]);
    randomizeDefaults({ params: {} } as PatternOptions, withoutG, r1.fn);
    expect(r1.count()).toBe(3);

    const r2 = countingRand([0.1, 0.2, 0.3, 0.4, 0.5]);
    randomizeDefaults({ params: {} } as PatternOptions, withG, r2.fn);
    // 4 sliders present, granularity now draws like the rest → 4.
    expect(r2.count()).toBe(4);
  });

  it('writes the granularity key into params (seed-randomized like any slider)', () => {
    const withG: ParamDef[] = [ordinary('a'), granularitySlider()];
    const r = countingRand([0.1, 0.9]);
    const out = randomizeDefaults({ params: {} } as PatternOptions, withG, r.fn);
    expect(Object.hasOwn(out.params ?? {}, 'granularity')).toBe(true);
    // Drawn from the second sequence value (0.9): min + 0.9*(max-min), snapped to step.
    expect(out.params?.granularity).toBeGreaterThan(1);
  });

  it('stream parity: ordinary sliders BEFORE granularity keep their draws; a slider AFTER shifts by one', () => {
    // granularity inserted in the MIDDLE: it now consumes a draw, so the ordinary
    // slider that follows it takes the NEXT value in the stream (position matters).
    const withoutG: ParamDef[] = [ordinary('a'), ordinary('b')];
    const withG: ParamDef[] = [ordinary('a'), granularitySlider(), ordinary('b')];
    const seq = [0.123, 0.456, 0.789];

    const r1 = countingRand(seq);
    const out1 = randomizeDefaults({ params: {} } as PatternOptions, withoutG, r1.fn);

    const r2 = countingRand(seq);
    const out2 = randomizeDefaults({ params: {} } as PatternOptions, withG, r2.fn);

    // 'a' (before granularity) unchanged; 'b' (after) now draws seq[2] not seq[1].
    expect(out2.params?.a).toBe(out1.params?.a);
    expect(out2.params?.b).not.toBe(out1.params?.b);
  });
});

describe('granularity slider — getEffectiveParams', () => {
  it('consumes ONE rand() for the granularity slider (N+1 draws), like any slider (#3474)', () => {
    const withoutG: ParamDef[] = [ordinary('a'), ordinary('b')];
    const withG: ParamDef[] = [ordinary('a'), ordinary('b'), granularitySlider()];

    let n1 = 0;
    getEffectiveParams(1, withoutG, () => () => { const v = [0.1, 0.2, 0.3][n1 % 3]; n1++; return v; });
    expect(n1).toBe(2);

    let n2 = 0;
    getEffectiveParams(1, withG, () => () => { const v = [0.1, 0.2, 0.3][n2 % 3]; n2++; return v; });
    expect(n2).toBe(3);
  });

  it('seed-randomizes granularity: the resolved value varies by seed and stays in range', () => {
    const withG: ParamDef[] = [ordinary('a'), granularitySlider()];
    const values = new Set<number>();
    for (const seed of [1, 42, 999, 123456]) {
      const eff = getEffectiveParams(seed, withG, (s) => {
        // simple deterministic per-seed prng surrogate
        let x = s;
        return () => { x = (x * 1103515245 + 12345) & 0x7fffffff; return (x % 1000) / 1000; };
      });
      expect(eff.granularity).toBeGreaterThanOrEqual(0.2);
      expect(eff.granularity).toBeLessThanOrEqual(5);
      values.add(eff.granularity);
    }
    // Not pinned to the default — different seeds resolve different granularities.
    expect(values.size).toBeGreaterThan(1);
  });

  it('stream parity: ordinary slider BEFORE granularity keeps its value; one AFTER shifts by one draw', () => {
    const withoutG: ParamDef[] = [ordinary('a'), ordinary('b')];
    const withG: ParamDef[] = [ordinary('a'), granularitySlider(), ordinary('b')];
    const seq = [0.321, 0.654, 0.987];
    const mk = () => { let i = 0; return () => seq[i++ % seq.length]; };

    const e1 = getEffectiveParams(0, withoutG, mk);
    const e2 = getEffectiveParams(0, withG, mk);

    expect(e2.a).toBe(e1.a);
    expect(e2.b).not.toBe(e1.b);
  });
});
