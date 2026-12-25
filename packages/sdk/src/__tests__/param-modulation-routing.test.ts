/**
 * Profile-based modulation routing (pgen#2191 — the correctness keystone of epic
 * pgen#2185). `resolveModulatedParams` is the SINGLE shared chokepoint every render
 * path calls (viewer generate-on-canvas, composer resolve-bg-anim-params, and
 * the CLI/OGP/export renderer). It routes each modulated slider by
 * `getModulationProfile(def)`:
 *
 *   - 'smooth'      → continuous interpolated value (unchanged pre-pgen#2191).
 *   - 'stepped'     → value-domain quantize to the slider's `step` grid.
 *   - 'structural'  → FORCED quantize (sample-and-hold) — ALWAYS on-grid, even
 *                     when `steppedParams` is NOT passed. Never off-grid.
 *   - 'granularity' → continuous (smooth "zoom-breathing"), NOT quantized.
 *
 * These tests use SYNTHETIC SliderParamDefs (NOT real generators).
 * Each synthetic profile is exercised in one resolver call.
 */
import { describe, it, expect } from 'vitest';
import {
  evaluateParamAtTime,
  quantizeToStep,
  resolveModulatedParams,
  type LfoSource,
  type ParamModulation,
} from '../param-modulation.js';
import { getModulationProfile } from '../modulation-profile.js';
import type { ParamDef } from '../types.js';

const T = 4; // loop period in seconds (default per spec §4)

function lfo(waveform: LfoSource['waveform'], rate: number, phase = 0): LfoSource {
  return { kind: 'lfo', waveform, rate, phase };
}

// ── Synthetic param defs, one per profile ───────────────────────────────────
//
// Verified profiles (asserted in the first test below so a future classifier
// change cannot silently re-route them):
//   smoothFloat   step 0.1, key 'smoothFloat'   → 'smooth'
//   steppedInt    step 1,   key 'sides'          → 'stepped'   (non-structural)
//   structuralInt step 1,   key 'gridDivisions'  → 'structural' (count needle)
//   granularityZ  step 0.05, granularity:true    → 'granularity'
const PARAM_DEFS: ParamDef[] = [
  { key: 'smoothFloat', label: 'Smooth Float', type: 'slider', min: 0, max: 10, step: 0.1, defaultValue: 5 },
  { key: 'sides', label: 'Sides', type: 'slider', min: 1, max: 16, step: 1, defaultValue: 4 },
  { key: 'gridDivisions', label: 'Grid Divisions', type: 'slider', min: 1, max: 16, step: 1, defaultValue: 4 },
  { key: 'granularityZ', label: 'Granularity', type: 'slider', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
];

const sliderByKey = (key: string) =>
  PARAM_DEFS.find((d): d is Extract<ParamDef, { type: 'slider' }> => d.type === 'slider' && d.key === key)!;

/** A monotonic 0→1 ramp source (sawtooth rate 1): evalSource = 2τ − 1. */
function rampMod(paramKey: string, depth: number): ParamModulation {
  return { paramKey, enabled: true, sources: [lfo('sawtooth', 1)], depths: [depth] };
}

describe('#2191 routing — synthetic param defs classify to the four profiles', () => {
  it('the fixtures classify as smooth / stepped / structural / granularity', () => {
    expect(getModulationProfile(sliderByKey('smoothFloat'))).toBe('smooth');
    expect(getModulationProfile(sliderByKey('sides'))).toBe('stepped');
    expect(getModulationProfile(sliderByKey('gridDivisions'))).toBe('structural');
    expect(getModulationProfile(sliderByKey('granularityZ'))).toBe('granularity');
  });
});

describe('#2191 routing — each profile resolves through the shared chokepoint', () => {
  // Drive every param with the SAME ramp LFO over a whole loop. Centers chosen
  // so the swing covers a meaningful sub-range of each slider.
  const modulations: Record<string, ParamModulation> = {
    smoothFloat: rampMod('smoothFloat', 4), // center 5 ± 4 → [1, 9]
    sides: rampMod('sides', 6), // center 8 ± 6 → [2, 14]
    gridDivisions: rampMod('gridDivisions', 6), // center 8 ± 6 → [2, 14]
    granularityZ: rampMod('granularityZ', 2), // center 2.5 ± 2 → [0.5, 4.5]
  };
  const center = { smoothFloat: 5, sides: 8, gridDivisions: 8, granularityZ: 2.5 };

  const N = 60;
  function sampleLoop(steppedParams?: ReadonlySet<string>) {
    const series: Record<string, number[]> = {
      smoothFloat: [],
      sides: [],
      gridDivisions: [],
      granularityZ: [],
    };
    for (let i = 0; i < N; i++) {
      const t = (i / N) * T;
      const out = resolveModulatedParams({
        baseParams: {},
        modulations,
        paramDefs: PARAM_DEFS,
        center,
        timeSec: t,
        durationSec: T,
        steppedParams,
      });
      for (const k of Object.keys(series)) series[k].push(out[k]);
    }
    return series;
  }

  const onGrid = (key: string) => (v: number) => {
    const d = sliderByKey(key);
    expect(quantizeToStep(v, d.min, d.max, d.step)).toBe(v);
  };

  it("'smooth' varies continuously and is byte-identical to the raw (pre-#2191) smooth value", () => {
    // NO steppedParams opt-in. Smooth profile → never quantized → matches
    // evaluateParamAtTime exactly (the pre-pgen#2191 continuous resolve).
    const d = sliderByKey('smoothFloat');
    for (let i = 0; i < N; i++) {
      const t = (i / N) * T;
      const out = resolveModulatedParams({
        baseParams: {},
        modulations: { smoothFloat: modulations.smoothFloat },
        paramDefs: PARAM_DEFS,
        center,
        timeSec: t,
        durationSec: T,
      });
      const direct = evaluateParamAtTime(center.smoothFloat, d.min, d.max, modulations.smoothFloat, t, T);
      expect(out.smoothFloat).toBe(direct); // toBe = byte-identical
    }
    // And it genuinely moves off the grid (proves it is NOT being quantized).
    const series = sampleLoop().smoothFloat;
    const anyOffGrid = series.some((v) => quantizeToStep(v, d.min, d.max, d.step) !== v);
    expect(anyOffGrid).toBe(true);
  });

  it("'stepped' holds discrete on-grid integer values WITHOUT any steppedParams opt-in", () => {
    const series = sampleLoop().sides; // no opt-in passed
    series.forEach(onGrid('sides'));
    series.forEach((v) => expect(Number.isInteger(v)).toBe(true));
    // It actually steps through several distinct holds (not a frozen constant).
    const distinct = new Set(series);
    expect(distinct.size).toBeGreaterThan(2);
    // At least one genuine HOLD (consecutive equal samples — a continuous
    // resolver would change every frame).
    expect(series.some((v, i) => i > 0 && v === series[i - 1])).toBe(true);
  });

  it("'structural' holds discrete on-grid values — FORCED even though steppedParams is NOT passed", () => {
    const series = sampleLoop().gridDivisions; // deliberately no opt-in
    series.forEach(onGrid('gridDivisions'));
    series.forEach((v) => expect(Number.isInteger(v)).toBe(true));
    const distinct = new Set(series);
    expect(distinct.size).toBeGreaterThan(2);
    expect(series.some((v, i) => i > 0 && v === series[i - 1])).toBe(true);
  });

  it("'granularity' varies continuously (zoom-breathing) and is NOT quantized", () => {
    const d = sliderByKey('granularityZ');
    const series = sampleLoop().granularityZ; // no opt-in
    // Must match the raw smooth signal exactly.
    for (let i = 0; i < N; i++) {
      const t = (i / N) * T;
      const direct = evaluateParamAtTime(center.granularityZ, d.min, d.max, modulations.granularityZ, t, T);
      expect(series[i]).toBe(direct);
    }
    // And it lands off the 0.05 grid somewhere (proves continuity).
    const anyOffGrid = series.some((v) => quantizeToStep(v, d.min, d.max, d.step) !== v);
    expect(anyOffGrid).toBe(true);
  });

  it("'granularity' is NOT force-quantized even when its key is listed in steppedParams", () => {
    // steppedParams is a force-STEPPED override but must never override the
    // granularity continuity contract (pgen#2191).
    const d = sliderByKey('granularityZ');
    const forced = sampleLoop(new Set(['granularityZ'])).granularityZ;
    for (let i = 0; i < N; i++) {
      const t = (i / N) * T;
      const direct = evaluateParamAtTime(center.granularityZ, d.min, d.max, modulations.granularityZ, t, T);
      expect(forced[i]).toBe(direct);
    }
  });
});

describe('#2191 force-stepped invariant — structural is ALWAYS on-grid (never off-grid)', () => {
  // The acceptance keystone: across many frames AND many durations, every
  // resolved structural value satisfies the on-grid identity. There is no path
  // (smooth request, missing steppedParams) by which a structural param escapes
  // the grid.
  const def = sliderByKey('gridDivisions');
  const onGridValue = (v: number) =>
    quantizeToStep(v, def.min, def.max, def.step);

  it('every resolved structural value equals clamp(min + round((v-min)/step)*step, min, max)', () => {
    const mod = rampMod('gridDivisions', 50); // huge depth → slams both rails
    const center = { gridDivisions: 8 };
    const FRAMES = 240;
    for (const durationSec of [1, 4, 7.3]) {
      for (let i = 0; i <= FRAMES; i++) {
        const t = (i / FRAMES) * durationSec; // sweep [0, T]
        for (const steppedParams of [undefined, new Set<string>(), new Set(['gridDivisions'])]) {
          const out = resolveModulatedParams({
            baseParams: {},
            modulations: { gridDivisions: mod },
            paramDefs: PARAM_DEFS,
            center,
            timeSec: t,
            durationSec,
            steppedParams,
          });
          const v = out.gridDivisions;
          // On-grid identity (the structural force-stepped invariant).
          expect(v).toBe(onGridValue(v));
          expect(Number.isInteger(v)).toBe(true);
          expect(v).toBeGreaterThanOrEqual(def.min);
          expect(v).toBeLessThanOrEqual(def.max);
        }
      }
    }
  });

  it('structural seam parity: value(0) === value(T) with forced quantization', () => {
    const mod = rampMod('gridDivisions', 6);
    const args = {
      baseParams: {},
      modulations: { gridDivisions: mod },
      paramDefs: PARAM_DEFS,
      center: { gridDivisions: 8 },
      durationSec: T,
    };
    const atStart = resolveModulatedParams({ ...args, timeSec: 0 });
    const atEnd = resolveModulatedParams({ ...args, timeSec: T });
    expect(atEnd.gridDivisions).toBe(atStart.gridDivisions);
  });
});

describe('#2191 steppedParams reconciliation — force-stepped UNION with profile routing', () => {
  it('a smooth param IS quantized when force-listed in steppedParams', () => {
    // smoothFloat (step 0.1) would normally stay continuous; the explicit
    // override forces it onto the grid.
    const d = sliderByKey('smoothFloat');
    const mod = rampMod('smoothFloat', 4);
    const center = { smoothFloat: 5 };
    let sawForcedGrid = false;
    for (let i = 0; i < 40; i++) {
      const t = (i / 40) * T;
      const out = resolveModulatedParams({
        baseParams: {},
        modulations: { smoothFloat: mod },
        paramDefs: PARAM_DEFS,
        center,
        timeSec: t,
        durationSec: T,
        steppedParams: new Set(['smoothFloat']),
      });
      // Every value is on its own 0.1 grid.
      expect(out.smoothFloat).toBe(quantizeToStep(out.smoothFloat, d.min, d.max, d.step));
      const raw = evaluateParamAtTime(center.smoothFloat, d.min, d.max, mod, t, T);
      if (quantizeToStep(raw, d.min, d.max, d.step) !== raw) sawForcedGrid = true;
    }
    // The override actually snapped at least one otherwise-off-grid value.
    expect(sawForcedGrid).toBe(true);
  });

  it('a smooth param with NO opt-in stays byte-identical to today (the byte-stability floor)', () => {
    const d = sliderByKey('smoothFloat');
    const mod = rampMod('smoothFloat', 4);
    for (const t of [0, 0.37, 1, 1.93, 2.5, T]) {
      const out = resolveModulatedParams({
        baseParams: {},
        modulations: { smoothFloat: mod },
        paramDefs: PARAM_DEFS,
        center: { smoothFloat: 5 },
        timeSec: t,
        durationSec: T,
      });
      expect(out.smoothFloat).toBe(evaluateParamAtTime(5, d.min, d.max, mod, t, T));
    }
  });
});

describe('#2191 export parity — editor resolve path === CLI/export resolve path (resolver level)', () => {
  // Both the editor (viewer generate-on-canvas:139 / composer
  // resolve-bg-anim-params:68) and the CLI/OGP/export renderer
  // (src/renderer.ts:168, :296) call THIS function. With identical args they
  // therefore produce byte-identical discrete values — proven concretely for a
  // stepped param at several frames. (A renderPattern-level smoke that a stepped
  // modulation yields on-grid pixel-driving params lives in
  // test/renderer-modulation.test.ts, which drives the real src/renderer.ts
  // pre-pass.)
  it('a stepped param resolves to IDENTICAL discrete values across both call sites', () => {
    const mod = rampMod('sides', 6);
    const center = { sides: 8 };
    const editorArgs = {
      baseParams: {} as Record<string, number>,
      modulations: { sides: mod },
      paramDefs: PARAM_DEFS,
      center,
      durationSec: T,
    };
    // The export renderer builds the SAME args object shape (baseParams,
    // modulations, paramDefs, center, timeSec, durationSec). Same inputs ⇒
    // same output through the single chokepoint.
    const exportArgs = { ...editorArgs };
    for (const timeSec of [0, 0.5, 1.234, 2.0, 3.7, T]) {
      const editorValue = resolveModulatedParams({ ...editorArgs, timeSec }).sides;
      const exportValue = resolveModulatedParams({ ...exportArgs, timeSec }).sides;
      expect(exportValue).toBe(editorValue); // byte-identical discrete value
      // … and it is on-grid (the stepped contract holds on both paths).
      const d = sliderByKey('sides');
      expect(editorValue).toBe(quantizeToStep(editorValue, d.min, d.max, d.step));
    }
  });
});
