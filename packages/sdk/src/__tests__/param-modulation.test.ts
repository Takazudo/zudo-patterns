import { describe, it, expect } from 'vitest';
import {
  evalSource,
  evaluateParamAtTime,
  hasActiveModulation,
  quantizeToStep,
  resolveModulatedParams,
  MAX_MOD_SOURCES,
  NOISE_CACHE_MAX,
  _clearNoiseCacheForTest,
  cubicBezier,
  type LfoSource,
  type NoiseSource,
  type ArEnvSource,
  type RampSource,
  type ParamModulation,
} from '../param-modulation.js';
import { createRandom } from '../seeded-random.js';
import { getEffectiveParams } from '../randomize-defaults.js';
import type { ParamDef } from '../types.js';

const T = 4; // loop period in seconds (default per spec §4)

function lfo(waveform: LfoSource['waveform'], rate: number, phase = 0): LfoSource {
  return { kind: 'lfo', waveform, rate, phase };
}
function noise(radius = 2, scale = 1, seed = 7): NoiseSource {
  return { kind: 'noise', radius, scale, seed };
}
function ar(
  attack: number,
  release: number,
  attackCurve: ArEnvSource['attackCurve'] = 'linear',
  releaseCurve: ArEnvSource['releaseCurve'] = 'linear',
  curveAmount = 2,
): ArEnvSource {
  return { kind: 'arEnv', attack, release, attackCurve, releaseCurve, curveAmount };
}
function ramp(
  controlPoints: RampSource['controlPoints'] = [0, 0, 0.58, 1],
  delay = 0.1,
  rampLen = 0.6,
  stay = 0.3,
  steps?: number,
): RampSource {
  return { kind: 'ramp', controlPoints, delay, ramp: rampLen, stay, steps };
}

describe('MAX_MOD_SOURCES', () => {
  it('is 3 (locked, spec §5)', () => {
    expect(MAX_MOD_SOURCES).toBe(3);
  });
});

describe('seamless loop: value(t=0) === value(t=T)', () => {
  const periodic: { name: string; src: LfoSource | NoiseSource }[] = [
    { name: 'sine', src: lfo('sine', 3) },
    { name: 'triangle', src: lfo('triangle', 2) },
    { name: 'sawtooth (int rate)', src: lfo('sawtooth', 4) },
    { name: 'square (int rate)', src: lfo('square', 5) },
    { name: 'noise', src: noise(2, 1, 7) },
  ];

  for (const { name, src } of periodic) {
    it(`${name}: exact equality at the loop boundary`, () => {
      const start = evalSource(src, 0, T);
      const end = evalSource(src, T, T);
      // τ wraps so both endpoints map to τ=0 exactly — strict equality holds.
      expect(end).toBe(start);
    });
  }

  it('LFO with phase offset is still exactly seamless', () => {
    const src = lfo('sine', 2, 0.25);
    expect(evalSource(src, T, T)).toBe(evalSource(src, 0, T));
  });

  it('quadrature LFO pair models (cos, sin) drift seam', () => {
    const x = lfo('sine', 1, 0); // sin(0) = 0 at t=0
    const y = lfo('sine', 1, 0.25); // sin(π/2) = 1 at t=0
    expect(evalSource(x, T, T)).toBe(evalSource(x, 0, T));
    expect(evalSource(y, T, T)).toBe(evalSource(y, 0, T));
    expect(evalSource(y, 0, T)).toBeCloseTo(1, 12);
  });
});

describe('AR envelope seam-clamp (spec §4.3)', () => {
  it('s(t→T) === s(0) === 0 even with no hold (a + r = 1)', () => {
    const src = ar(0.5, 0.5, 'exp', 'log', 4); // no hold phase
    expect(evalSource(src, 0, T)).toBe(0);
    expect(evalSource(src, T, T)).toBe(0);
    expect(evalSource(src, T, T)).toBe(evalSource(src, 0, T));
  });

  it('s(t→T) === s(0) when there is a hold phase', () => {
    const src = ar(0.3, 0.3, 'linear', 'linear', 2); // hold from 0.6..1
    expect(evalSource(src, 0, T)).toBe(0);
    expect(evalSource(src, T, T)).toBe(0);
  });

  it('attack rises 0→1 across the attack segment', () => {
    const src = ar(0.5, 0.5, 'linear', 'linear', 0);
    expect(evalSource(src, 0, T)).toBe(0);
    // peak at end of attack (τ = a = 0.5 → t = 2)
    expect(evalSource(src, 2, T)).toBeCloseTo(1, 9);
  });

  it('output never leaves [0, 1]', () => {
    const src = ar(0.4, 0.4, 'exp', 'log', 8);
    for (let i = 0; i <= 40; i++) {
      const t = (i / 40) * T;
      const v = evalSource(src, t, T);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });
});

describe('AR curve shapes (spec §4.3 ordering)', () => {
  // Sample the attack segment interior, before its midpoint.
  // exp = ease-in (slow→fast) ⇒ below linear early; log = ease-out ⇒ above linear early.
  const attackLen = 1.0; // attack fraction = whole loop, no release
  const tEarly = 0.25 * T; // τ = 0.25, u = 0.25 within attack

  it('exp attack is below linear before the midpoint', () => {
    const lin = ar(attackLen, 0, 'linear', 'linear', 4);
    const exp = ar(attackLen, 0, 'exp', 'linear', 4);
    expect(evalSource(exp, tEarly, T)).toBeLessThan(evalSource(lin, tEarly, T));
  });

  it('log attack is above linear before the midpoint', () => {
    const lin = ar(attackLen, 0, 'linear', 'linear', 4);
    const log = ar(attackLen, 0, 'log', 'linear', 4);
    expect(evalSource(log, tEarly, T)).toBeGreaterThan(evalSource(lin, tEarly, T));
  });

  it('full ordering exp < linear < log in the early attack', () => {
    const exp = evalSource(ar(attackLen, 0, 'exp', 'linear', 4), tEarly, T);
    const lin = evalSource(ar(attackLen, 0, 'linear', 'linear', 4), tEarly, T);
    const log = evalSource(ar(attackLen, 0, 'log', 'linear', 4), tEarly, T);
    expect(exp).toBeLessThan(lin);
    expect(lin).toBeLessThan(log);
  });

  it('curveAmount === 0 degenerates exp/log to linear', () => {
    const exp = evalSource(ar(attackLen, 0, 'exp', 'linear', 0), tEarly, T);
    const lin = evalSource(ar(attackLen, 0, 'linear', 'linear', 0), tEarly, T);
    const log = evalSource(ar(attackLen, 0, 'log', 'linear', 0), tEarly, T);
    expect(exp).toBeCloseTo(lin, 12);
    expect(log).toBeCloseTo(lin, 12);
  });
});

describe('ramp source (spec §4, #2209)', () => {
  // Default ramp: delay 0.1, ramp 0.6, stay 0.3 (sum = 1.0). With ease-out
  // control points [0,0,0.58,1] the rise is monotone non-decreasing.
  // τ phases at T=4: delay → t∈[0, 0.4); ramp → t∈[0.4, 2.8); stay → t∈[2.8, 4).

  it('τ=0 (delay phase) → 0', () => {
    expect(evalSource(ramp(), 0, T)).toBe(0);
  });

  it('mid-delay → still 0', () => {
    // τ = 0.05 (t = 0.2) is inside the delay [0, 0.1)
    expect(evalSource(ramp(), 0.05 * T, T)).toBe(0);
  });

  it('mid-ramp → an eased value strictly between 0 and 1 (monotone curve)', () => {
    // τ = 0.4 (t = 1.6) is inside the ramp [0.1, 0.7); progress = (0.4−0.1)/0.6 = 0.5
    const v = evalSource(ramp(), 0.4 * T, T);
    expect(v).toBeGreaterThan(0);
    expect(v).toBeLessThan(1);
  });

  it('mid-stay → 1 (hold at top)', () => {
    // τ = 0.8 (t = 3.2) is inside the stay [0.7, 1.0)
    expect(evalSource(ramp(), 0.8 * T, T)).toBe(1);
  });

  it('τ past delay+ramp+stay → 0 (dead-hold at base)', () => {
    // sum < 1 so the 4th phase is reachable: delay 0.1 + ramp 0.3 + stay 0.2 = 0.6
    const r = ramp([0, 0, 0.58, 1], 0.1, 0.3, 0.2);
    // stayEnd = 0.6; τ = 0.8 (t = 3.2) is past it → dead-hold base
    expect(evalSource(r, 0.8 * T, T)).toBe(0);
  });

  it('loop endpoints match: evalSource(ramp, 0, T) === evalSource(ramp, T, T)', () => {
    // NOT seamlessness — both map to τ=0 (delay phase → 0) via the τ-wrap.
    const r = ramp();
    expect(evalSource(r, T, T)).toBe(evalSource(r, 0, T));
    expect(evalSource(r, T, T)).toBe(0);
  });

  it('is monotonic non-decreasing across the ramp phase for an ease-out curve', () => {
    // ease-out [0,0,0.58,1] is monotone; sample densely within the ramp window.
    const r = ramp([0, 0, 0.58, 1], 0.1, 0.6, 0.3);
    const rampStart = 0.1;
    const rampEnd = 0.7;
    let prev = -Infinity;
    const N = 50;
    for (let i = 0; i <= N; i++) {
      const tau = rampStart + (i / N) * (rampEnd - rampStart) * 0.999; // stay inside [start, end)
      const v = evalSource(r, tau * T, T);
      expect(v).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = v;
    }
  });

  it('a back/overshoot curve produces an intermediate eased value > 1', () => {
    // [0.34,1.56,0.64,1] overshoots; somewhere across the ramp y exceeds 1.
    const r = ramp([0.34, 1.56, 0.64, 1], 0.1, 0.6, 0.3);
    const rampStart = 0.1;
    const rampEnd = 0.7;
    let maxV = -Infinity;
    const N = 200;
    for (let i = 0; i < N; i++) {
      const tau = rampStart + (i / N) * (rampEnd - rampStart);
      maxV = Math.max(maxV, evalSource(r, tau * T, T));
    }
    expect(maxV).toBeGreaterThan(1);
  });

  it('steps mode quantizes the eased rise into distinct plateaus', () => {
    // 4 steps over a linear-ish ease → the ramp phase yields a small set of
    // discrete eased values (plateaus), not a continuous sweep.
    const r = ramp([0, 0, 0.58, 1], 0.1, 0.6, 0.3, 4);
    const rampStart = 0.1;
    const rampEnd = 0.7;
    const seen = new Set<number>();
    const N = 120;
    for (let i = 0; i < N; i++) {
      const tau = rampStart + (i / N) * (rampEnd - rampStart) * 0.999;
      seen.add(evalSource(r, tau * T, T));
    }
    // floor(e·4)/4 ⇒ plateaus drawn from {0, 0.25, 0.5, 0.75}; many fewer
    // distinct values than the 120 samples (genuine quantization).
    expect(seen.size).toBeGreaterThan(1);
    expect(seen.size).toBeLessThanOrEqual(4);
    for (const v of seen) {
      expect(Number.isInteger(v * 4)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('defensive ramp > 0 guard: a zero ramp never divides by zero', () => {
    // ramp = 0 collapses the rise phase; delay then top-hold then base.
    const r = ramp([0, 0, 0.58, 1], 0.2, 0, 0.3);
    expect(evalSource(r, 0.1 * T, T)).toBe(0); // delay phase
    expect(Number.isFinite(evalSource(r, 0.2 * T, T))).toBe(true); // at rampEnd boundary
    // stay phase [0.2, 0.5) → top
    expect(evalSource(r, 0.35 * T, T)).toBe(1);
    // past stayEnd (0.5) → base
    expect(evalSource(r, 0.8 * T, T)).toBe(0);
  });
});

describe('cubicBezier solver (#2209)', () => {
  it('passes through the fixed endpoints (0→0, 1→1)', () => {
    const ease = cubicBezier(0.34, 1.56, 0.64, 1);
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
  });

  it('clamps input p outside [0, 1]', () => {
    const ease = cubicBezier(0, 0, 0.58, 1);
    expect(ease(-0.5)).toBe(0);
    expect(ease(1.5)).toBe(1);
  });

  it('linear control points [0,0,1,1] are ≈ identity', () => {
    const ease = cubicBezier(0, 0, 1, 1);
    for (const p of [0.1, 0.25, 0.5, 0.73, 0.9]) {
      expect(ease(p)).toBeCloseTo(p, 6);
    }
  });

  it('does NOT clamp output y — an overshoot curve returns y > 1', () => {
    const ease = cubicBezier(0.34, 1.56, 0.64, 1);
    let maxY = -Infinity;
    for (let i = 1; i < 100; i++) maxY = Math.max(maxY, ease(i / 100));
    expect(maxY).toBeGreaterThan(1);
  });

  it('is deterministic (same input ⇒ same output)', () => {
    const ease = cubicBezier(0.25, 0.1, 0.25, 1);
    expect(ease(0.42)).toBe(ease(0.42));
  });

  it('terminates on a flat / pathological curve (capped bisection)', () => {
    // A near-flat x-curve stresses the Newton + bisection fallback; it must
    // return a finite value, not hang.
    const ease = cubicBezier(1, 0, 1, 1);
    expect(Number.isFinite(ease(0.5))).toBe(true);
  });
});

describe('evaluateParamAtTime — clamping (spec §5)', () => {
  const min = 0;
  const max = 10;
  const center = 5;

  it('clamps to max with a huge positive depth', () => {
    const mod: ParamModulation = {
      paramKey: 'p',
      enabled: true,
      sources: [lfo('square', 1)], // outputs +1 / -1
      depths: [1000],
    };
    // square at t=0 is +1 ⇒ 5 + 1000 ⇒ clamp to 10
    expect(evaluateParamAtTime(center, min, max, mod, 0, T)).toBe(max);
  });

  it('clamps to min with a huge negative contribution', () => {
    const mod: ParamModulation = {
      paramKey: 'p',
      enabled: true,
      sources: [lfo('square', 1)],
      depths: [-1000],
    };
    expect(evaluateParamAtTime(center, min, max, mod, 0, T)).toBe(min);
  });

  it('never exceeds [min, max] across a whole loop', () => {
    const mod: ParamModulation = {
      paramKey: 'p',
      enabled: true,
      sources: [lfo('sine', 2), noise(3, 2, 1), ar(0.3, 0.3, 'exp', 'log', 6)],
      depths: [50, 50, 50],
    };
    for (let i = 0; i <= 100; i++) {
      const t = (i / 100) * T;
      const v = evaluateParamAtTime(center, min, max, mod, t, T);
      expect(v).toBeGreaterThanOrEqual(min);
      expect(v).toBeLessThanOrEqual(max);
    }
  });

  it('disabled modulation returns clamped center', () => {
    const mod: ParamModulation = {
      paramKey: 'p',
      enabled: false,
      sources: [lfo('square', 1)],
      depths: [1000],
    };
    expect(evaluateParamAtTime(center, min, max, mod, 0, T)).toBe(center);
  });

  it('undefined modulation returns clamped center', () => {
    expect(evaluateParamAtTime(center, min, max, undefined, 1.234, T)).toBe(center);
    // also clamps an out-of-range center
    expect(evaluateParamAtTime(99, min, max, undefined, 0, T)).toBe(max);
  });

  it('empty sources returns clamped center', () => {
    const mod: ParamModulation = { paramKey: 'p', enabled: true, sources: [], depths: [] };
    expect(evaluateParamAtTime(center, min, max, mod, 1, T)).toBe(center);
  });

  it('all-zero depths returns clamped center', () => {
    const mod: ParamModulation = {
      paramKey: 'p',
      enabled: true,
      sources: [lfo('sine', 2), noise()],
      depths: [0, 0],
    };
    expect(evaluateParamAtTime(center, min, max, mod, 1.7, T)).toBe(center);
  });
});

describe('evaluateParamAtTime — multi-source sum (spec §5)', () => {
  it('two sources sum then re-clamp', () => {
    const min = -100;
    const max = 100;
    const center = 0;
    const s0 = lfo('square', 1); // +1 at t=0
    const s1 = lfo('sine', 1, 0.25); // +1 at t=0 (sin π/2)
    const mod: ParamModulation = {
      paramKey: 'p',
      enabled: true,
      sources: [s0, s1],
      depths: [3, 7],
    };
    const expected = center + 3 * evalSource(s0, 0, T) + 7 * evalSource(s1, 0, T);
    expect(evaluateParamAtTime(center, min, max, mod, 0, T)).toBeCloseTo(expected, 9);
    // ≈ 0 + 3*1 + 7*1 = 10
    expect(evaluateParamAtTime(center, min, max, mod, 0, T)).toBeCloseTo(10, 6);
  });

  it('large opposing sources cancel (clamp on the sum, not per source)', () => {
    const mod: ParamModulation = {
      paramKey: 'p',
      enabled: true,
      sources: [lfo('square', 1), lfo('square', 1)],
      depths: [1000, -1000],
    };
    // +1000 and -1000 cancel ⇒ stays at center, not clamped to a rail
    expect(evaluateParamAtTime(5, 0, 10, mod, 0, T)).toBeCloseTo(5, 9);
  });

  it('seamless across the loop for a multi-source param', () => {
    const mod: ParamModulation = {
      paramKey: 'p',
      enabled: true,
      sources: [lfo('sine', 2), lfo('triangle', 3), noise(2, 1, 9)],
      depths: [1, 1, 1],
    };
    expect(evaluateParamAtTime(5, -100, 100, mod, T, T)).toBe(
      evaluateParamAtTime(5, -100, 100, mod, 0, T),
    );
  });
});

describe('PRNG-consumption stability (acceptance: self-contained noise)', () => {
  it('evaluating a noise modulation does not perturb an external rand stream', () => {
    // Reference: draw N values from a fresh stream.
    const ref = createRandom(42);
    const before = Array.from({ length: 5 }, () => ref());

    // Independent stream: draw a few, evaluate a noise source mid-way, then continue.
    const live = createRandom(42);
    const seq: number[] = [live(), live()];
    const mod: ParamModulation = {
      paramKey: 'p',
      enabled: true,
      sources: [noise(3, 2, 123)],
      depths: [1],
    };
    // Multiple evaluations — must not touch `live`.
    evaluateParamAtTime(5, 0, 10, mod, 0.3, T);
    evaluateParamAtTime(5, 0, 10, mod, 1.1, T);
    evalSource(noise(1, 1, 999), 2.2, T);
    seq.push(live(), live(), live());

    // The continuation matches the reference: the evaluator consumed nothing.
    expect(seq).toEqual(before);
  });

  it('noise source is purely seed-derived (same seed ⇒ same signal)', () => {
    const a = evalSource(noise(2, 1, 55), 1.3, T);
    const b = evalSource(noise(2, 1, 55), 1.3, T);
    expect(b).toBe(a);
  });

  it('different seeds de-correlate', () => {
    const a = evalSource(noise(2, 1, 1), 1.3, T);
    const b = evalSource(noise(2, 1, 2), 1.3, T);
    expect(a).not.toBe(b);
  });
});

describe('evalSource determinism + purity', () => {
  it('is referentially transparent for every source kind', () => {
    const sources = [
      lfo('sine', 3, 0.1),
      noise(2, 1, 7),
      ar(0.4, 0.4, 'exp', 'log', 5),
      ramp([0.34, 1.56, 0.64, 1], 0.1, 0.6, 0.3),
    ];
    for (const s of sources) {
      const t = 1.234;
      expect(evalSource(s, t, T)).toBe(evalSource(s, t, T));
    }
  });

  it('non-integer LFO rate is rounded (rate 2.4 ≡ rate 2)', () => {
    const frac = lfo('sine', 2.4);
    const rounded = lfo('sine', 2);
    expect(evalSource(frac, 1.1, T)).toBe(evalSource(rounded, 1.1, T));
  });

  it('durationSec ≤ 0 anchors to the t=0 sample (defensive)', () => {
    const s = lfo('sine', 1, 0.25);
    expect(evalSource(s, 5, 0)).toBe(evalSource(s, 0, T));
  });
});

// ── Render-path plumbing (Wave 2, pgen#2051) ────────────────────────────────────

const PARAM_DEFS: ParamDef[] = [
  // slider params (all sliders are modulation targets)
  { key: 'amp', label: 'Amp', type: 'slider', min: 0, max: 10, step: 0.5, defaultValue: 5 },
  // freq has an integer step (1) + a non-structural key, so pgen#2191 profile-based
  // routing would auto-classify it 'stepped' (auto-quantized). These legacy
  // pgen#2186 cases predate that routing and assert freq's RAW continuous value
  // unless they explicitly opt it into `steppedParams`. Pin it to 'smooth' so
  // the force-stepped override (steppedParams) is what drives quantization here;
  // the pgen#2191 routing suite uses its own un-pinned defs to prove auto-stepping.
  { key: 'freq', label: 'Freq', type: 'slider', min: 1, max: 16, step: 1, defaultValue: 4, modulationProfile: 'smooth' },
  // an ordinary slider; every slider is a valid modulation target.
  { key: 'fixed', label: 'Fixed', type: 'slider', min: 0, max: 100, step: 1, defaultValue: 20 },
  // select / toggle are never modulation targets
  { key: 'mode', label: 'Mode', type: 'select', options: [{ value: 0, label: 'A' }, { value: 1, label: 'B' }], defaultValue: 0 },
];

function mod(paramKey: string, opts: Partial<ParamModulation> = {}): ParamModulation {
  return {
    paramKey,
    enabled: true,
    sources: [lfo('sine', 1, 0)],
    depths: [2],
    ...opts,
  };
}

describe('hasActiveModulation (spec §6.1)', () => {
  it('false when modulations is undefined', () => {
    expect(hasActiveModulation(PARAM_DEFS, undefined)).toBe(false);
  });

  it('false when the only modulation is disabled', () => {
    expect(hasActiveModulation(PARAM_DEFS, { amp: mod('amp', { enabled: false }) })).toBe(false);
  });

  it('false when the modulation has no sources', () => {
    expect(hasActiveModulation(PARAM_DEFS, { amp: mod('amp', { sources: [], depths: [] }) })).toBe(false);
  });

  it('false when every depth is zero', () => {
    expect(hasActiveModulation(PARAM_DEFS, { amp: mod('amp', { depths: [0] }) })).toBe(false);
  });

  it('true when the target is an ordinary slider (every slider is a target)', () => {
    // `fixed` is a `type: 'slider'` def — valid modulation target.
    expect(hasActiveModulation(PARAM_DEFS, { fixed: mod('fixed') })).toBe(true);
  });

  it('false when the target is a non-slider param (select/toggle never modulate)', () => {
    // `mode` is a select — still rejected (only sliders are targets).
    expect(hasActiveModulation(PARAM_DEFS, { mode: mod('mode') })).toBe(false);
  });

  it('false when the target key does not exist at all', () => {
    expect(hasActiveModulation(PARAM_DEFS, { ghost: mod('ghost') })).toBe(false);
  });

  it('true when an enabled modulation targets a slider with a non-zero depth', () => {
    expect(hasActiveModulation(PARAM_DEFS, { amp: mod('amp') })).toBe(true);
  });

  it('true if ANY of several modulations is active', () => {
    const mods = {
      amp: mod('amp', { enabled: false }),
      freq: mod('freq'),
    };
    expect(hasActiveModulation(PARAM_DEFS, mods)).toBe(true);
  });

  it('false when paramDefs is undefined (no slider defs known)', () => {
    expect(hasActiveModulation(undefined, { amp: mod('amp') })).toBe(false);
  });
});

// parseOgpConfig passes the `modulations` map through WITHOUT deep validation
// (ogp-config.ts pgen#2058) — only the composer path runs validateModulations. The
// documented contract is that the render-path functions "silently ignore
// malformed entries". These cases lock that in: a hand-authored / programmatic
// OGP config carrying a malformed entry must be SKIPPED, never crash.
describe('malformed-modulation tolerance (ogp-config.ts pass-through contract)', () => {
  // Untrusted shapes — deliberately not ParamModulation; cast at the boundary.
  const malformed = (entry: unknown): Record<string, ParamModulation> =>
    ({ amp: entry } as unknown as Record<string, ParamModulation>);

  it('hasActiveModulation skips a null entry without throwing', () => {
    expect(() => hasActiveModulation(PARAM_DEFS, malformed(null))).not.toThrow();
    expect(hasActiveModulation(PARAM_DEFS, malformed(null))).toBe(false);
  });

  it('hasActiveModulation skips an enabled entry missing sources/depths', () => {
    const m = malformed({ paramKey: 'amp', enabled: true });
    expect(() => hasActiveModulation(PARAM_DEFS, m)).not.toThrow();
    expect(hasActiveModulation(PARAM_DEFS, m)).toBe(false);
  });

  it('resolveModulatedParams skips malformed entries and stays byte-stable', () => {
    const base = { amp: 5, freq: 4 };
    const run = (entry: unknown) =>
      resolveModulatedParams({
        baseParams: base,
        modulations: malformed(entry),
        paramDefs: PARAM_DEFS,
        center: { amp: 5, freq: 4, fixed: 20 },
        timeSec: 1,
        durationSec: T,
      });
    // null entry, and an enabled entry on a valid slider but missing
    // sources/depths (would reach evaluateParamAtTime and crash without the guard).
    for (const entry of [null, { paramKey: 'amp', enabled: true }]) {
      expect(() => run(entry)).not.toThrow();
      expect(run(entry)).toEqual(base);
    }
  });
});

describe('resolveModulatedParams (spec §3/§5/§8)', () => {
  const center = { amp: 5, freq: 4, fixed: 20 };

  it('identity when there are no modulations (byte-stable §7)', () => {
    const base = { amp: 5, freq: 4, fixed: 20 };
    const out = resolveModulatedParams({
      baseParams: base,
      modulations: undefined,
      paramDefs: PARAM_DEFS,
      center,
      timeSec: 1,
      durationSec: T,
    });
    expect(out).toEqual(base);
  });

  it('identity when the modulation is disabled', () => {
    const base = { amp: 5 };
    const out = resolveModulatedParams({
      baseParams: base,
      modulations: { amp: mod('amp', { enabled: false }) },
      paramDefs: PARAM_DEFS,
      center,
      timeSec: 1,
      durationSec: T,
    });
    expect(out).toEqual(base);
  });

  it('only the modulated key changes; other keys pass through untouched', () => {
    const base = { amp: 5, freq: 4, fixed: 20 };
    // sine rate-1 at τ=0.25 (t=1, T=4) → sin(π/2) = 1; depth 2 → +2 around center 5.
    const out = resolveModulatedParams({
      baseParams: base,
      modulations: { amp: mod('amp') },
      paramDefs: PARAM_DEFS,
      center,
      timeSec: 1,
      durationSec: T,
    });
    expect(out.amp).toBeCloseTo(7, 10);
    expect(out.freq).toBe(4);
    expect(out.fixed).toBe(20);
  });

  it('resolves a modulation on an ordinary slider', () => {
    // `fixed` [0,100] center 20. sine rate-1 at τ=0.25 → +1; depth 2 → 22.
    const base = { fixed: 20 };
    const out = resolveModulatedParams({
      baseParams: base,
      modulations: { fixed: mod('fixed') },
      paramDefs: PARAM_DEFS,
      center: { fixed: 20 },
      timeSec: 1,
      durationSec: T,
    });
    expect(out.fixed).toBeCloseTo(22, 10);
  });

  it('drops a modulation that targets a non-slider param (select)', () => {
    const base = { mode: 0 };
    const out = resolveModulatedParams({
      baseParams: base,
      modulations: { mode: mod('mode') },
      paramDefs: PARAM_DEFS,
      center: { mode: 0 },
      timeSec: 1,
      durationSec: T,
    });
    expect(out.mode).toBe(0);
  });

  it('re-clamps the summed result to the slider [min, max]', () => {
    // center 5 on [0,10], depth 100 → way over max at τ where sine>0.
    const out = resolveModulatedParams({
      baseParams: {},
      modulations: { amp: mod('amp', { depths: [100] }) },
      paramDefs: PARAM_DEFS,
      center: { amp: 5 },
      timeSec: 1,
      durationSec: T,
    });
    expect(out.amp).toBe(10); // clamped to max
  });

  it('center: user-set params win over seed-effective (spec §3)', () => {
    // Caller pre-merges: center = { ...seedEffective, ...userParams }.
    const seedEffective = getEffectiveParams(12345, PARAM_DEFS, createRandom);
    const userParams = { amp: 3 }; // user explicitly set amp = 3
    const mergedCenter = { ...seedEffective, ...userParams };
    // At τ=0 (t=0) sine = 0, so the result equals the center exactly → proves
    // which center value was used (user-set 3, not seed-effective).
    const out = resolveModulatedParams({
      baseParams: userParams,
      modulations: { amp: mod('amp') },
      paramDefs: PARAM_DEFS,
      center: mergedCenter,
      timeSec: 0,
      durationSec: T,
    });
    expect(out.amp).toBe(3);
  });

  it('center: seed-effective used when user has NOT set the param (spec §3)', () => {
    const seedEffective = getEffectiveParams(12345, PARAM_DEFS, createRandom);
    // No user override → center is the seed-effective value, NOT defaultValue.
    const out = resolveModulatedParams({
      baseParams: {},
      modulations: { amp: mod('amp') },
      paramDefs: PARAM_DEFS,
      center: seedEffective,
      timeSec: 0, // sine = 0 → result === center
      durationSec: T,
    });
    expect(out.amp).toBe(seedEffective.amp);
    // And the seed-effective value is (in general) NOT the bare default — the
    // whole point of §3.2. Assert it's at least a valid in-range value.
    expect(out.amp).toBeGreaterThanOrEqual(0);
    expect(out.amp).toBeLessThanOrEqual(10);
  });

  it('falls back to slider defaultValue when center is missing the key', () => {
    // center omits `amp`; resolver uses slider.defaultValue (5) at τ=0.
    const out = resolveModulatedParams({
      baseParams: {},
      modulations: { amp: mod('amp') },
      paramDefs: PARAM_DEFS,
      center: {},
      timeSec: 0,
      durationSec: T,
    });
    expect(out.amp).toBe(5); // defaultValue of `amp`
  });

  it('different timeSec values yield different params for an active modulation', () => {
    const args = {
      baseParams: {},
      modulations: { amp: mod('amp') },
      paramDefs: PARAM_DEFS,
      center: { amp: 5 },
      durationSec: T,
    };
    const a = resolveModulatedParams({ ...args, timeSec: 0 });
    const b = resolveModulatedParams({ ...args, timeSec: 1 });
    expect(a.amp).not.toBe(b.amp);
  });
});

// ── Wave 7 (pgen#2058): Extended seamless-loop verification (Task E, spec §4) ────
//
// The existing 'seamless loop' suite above covers one rate per waveform.
// This extension covers rates 1..5 × multiple phases for each waveform (§4.1),
// noise at typical settings (§4.2), and pins the AR-envelope seam behavior
// per §4.3 (seamless only under the force-clamp; non-seamless when release_end
// naturally ≠ attack_start is documented, bounded, and the implementation
// achieves seamlessness via the τ-wrap in loopPhase).

describe('Wave 7 — extended LFO seamless loop (rates 1..5, several phases) (spec §4.1)', () => {
  const waveforms: LfoSource['waveform'][] = ['sine', 'triangle', 'sawtooth', 'square'];
  const rates = [1, 2, 3, 4, 5];
  const phases = [0, 0.1, 0.25, 0.5, 0.75];

  for (const waveform of waveforms) {
    describe(`${waveform}`, () => {
      for (const rate of rates) {
        for (const phase of phases) {
          it(`rate=${rate} phase=${phase}: evalSource(0) === evalSource(T)`, () => {
            const src = lfo(waveform, rate, phase);
            // τ wraps to 0 at both endpoints — strict equality (no float epsilon).
            expect(evalSource(src, T, T)).toBe(evalSource(src, 0, T));
          });
        }
      }
    });
  }
});

describe('Wave 7 — extended noise seamless loop (typical settings) (spec §4.2)', () => {
  const testCases = [
    { radius: 0.5, scale: 1, seed: 0 },
    { radius: 2, scale: 1, seed: 7 },
    { radius: 4, scale: 2, seed: 42 },
    { radius: 1, scale: 0.5, seed: 3 },
    { radius: 8, scale: 8, seed: 99 },
  ];
  for (const { radius, scale, seed } of testCases) {
    it(`radius=${radius} scale=${scale} seed=${seed}: evalSource(0) === evalSource(T)`, () => {
      const src: NoiseSource = { kind: 'noise', radius, scale, seed };
      expect(evalSource(src, T, T)).toBe(evalSource(src, 0, T));
    });
  }
});

describe('Wave 7 — AR envelope seam behavior (spec §4.3)', () => {
  // §4.3: AR is seam-safe ONLY under the τ-wrap / force-clamp.
  // s(0) = 0 and s(T) = 0 because loopPhase wraps τ = 1 back to 0,
  // where the envelope is in phase-3 (hold = 0). This is the spec guarantee.

  it('AR seam-safe when attack + release = 1 (no hold): s(0) === s(T) === 0', () => {
    // §4.3: "AR is NOT seam-safe without it [the clamp]"
    // — but the τ-wrap in loopPhase satisfies the clamp implicitly.
    const src = ar(0.4, 0.6, 'linear', 'linear', 0); // a + r = 1, no hold
    expect(evalSource(src, 0, T)).toBe(0);
    expect(evalSource(src, T, T)).toBe(0);
    expect(evalSource(src, T, T)).toBe(evalSource(src, 0, T));
  });

  it('AR seam-safe when attack + release < 1 (has hold): s(0) === s(T) === 0', () => {
    const src = ar(0.3, 0.3, 'linear', 'linear', 0); // hold from 0.6..1
    expect(evalSource(src, 0, T)).toBe(0);
    expect(evalSource(src, T, T)).toBe(0);
  });

  it('AR with exp/log curves: s(0) === s(T) === 0 (seam-safe via τ-wrap)', () => {
    const src = ar(0.5, 0.5, 'exp', 'log', 4); // a + r = 1, no hold
    expect(evalSource(src, 0, T)).toBe(0);
    expect(evalSource(src, T, T)).toBe(0);
    expect(evalSource(src, T, T)).toBe(evalSource(src, 0, T));
  });

  // §4.3 states: the discontinuity naturally present in a running release segment
  // at the wrap point is bounded. Specifically, the last sample before the wrap
  // (at t = T - epsilon) is release phase value ~ approaching 0; at t = T the
  // τ-wrap snaps to 0, where the envelope re-evaluates to the attack-start = 0.
  // The "discontinuity" is therefore exactly 0 difference (both endpoints hit 0).
  // This test pins that documented behavior is present (not divergent).
  it('seam discontinuity is bounded: |s(T - ε) - s(T)| is finite and |s(T) - s(0)| = 0', () => {
    const src = ar(0.5, 0.5, 'linear', 'linear', 0);
    const nearEnd = evalSource(src, T - 0.001, T); // last-sample before wrap
    const atEnd = evalSource(src, T, T); // τ wraps to 0 ⇒ = 0
    const atStart = evalSource(src, 0, T);
    // Both endpoints = 0 (seamless at the boundary)
    expect(atEnd).toBe(0);
    expect(atStart).toBe(0);
    // The last mid-loop sample before wrap is in [0, 1] (bounded, not NaN)
    expect(nearEnd).toBeGreaterThanOrEqual(0);
    expect(nearEnd).toBeLessThanOrEqual(1);
    // The seam discontinuity IS zero (loopPhase clamp ensures this)
    expect(Math.abs(atEnd - atStart)).toBe(0);
  });

  it('AR: mid-loop values are non-trivial (envelope actually moves during the loop)', () => {
    const src = ar(0.3, 0.4, 'linear', 'linear', 0);
    // At the attack peak (τ = a = 0.3 → t = 0.3 * T)
    const peak = evalSource(src, 0.3 * T, T);
    expect(peak).toBeCloseTo(1, 9);
    // At some mid-release point the value is between 0 and 1
    const midRelease = evalSource(src, (0.3 + 0.2) * T, T); // halfway through release
    expect(midRelease).toBeGreaterThan(0);
    expect(midRelease).toBeLessThan(1);
  });
});

// ── Stepped / sample-and-hold quantization (pgen#2186) ──────────────────────────
//
// A continuous CV signal snaps to the param's `step` grid:
//   quantized = clamp(min + round((value − min) / step) · step, min, max)
// Opt-in is per-param via ResolveModulatedParamsArgs.steppedParams; with no
// opt-in the resolved value is the smooth continuous signal (byte-identical to
// today). This is VALUE-domain quantization (a pure function of the resolved
// value), not stateful time-domain sample-and-hold, so the seamless-loop
// guarantee survives for free.

describe('quantizeToStep (#2186)', () => {
  it('snaps to the nearest grid point min + k·step', () => {
    // grid: 1, 2, 3, … on [1, 16] step 1
    expect(quantizeToStep(1.4, 1, 16, 1)).toBe(1);
    expect(quantizeToStep(1.6, 1, 16, 1)).toBe(2);
    expect(quantizeToStep(2.49, 1, 16, 1)).toBe(2);
    expect(quantizeToStep(2.51, 1, 16, 1)).toBe(3);
  });

  it('respects a fractional step grid anchored at min', () => {
    // grid: 0, 0.5, 1, … on [0, 10] step 0.5
    expect(quantizeToStep(0.24, 0, 10, 0.5)).toBe(0);
    expect(quantizeToStep(0.26, 0, 10, 0.5)).toBeCloseTo(0.5, 12);
    expect(quantizeToStep(7.3, 0, 10, 0.5)).toBeCloseTo(7.5, 12);
  });

  it('grid is offset by min, not zero', () => {
    // min = 2, step = 3 ⇒ grid 2, 5, 8, 11, …
    expect(quantizeToStep(6.4, 2, 20, 3)).toBe(5);
    expect(quantizeToStep(6.6, 2, 20, 3)).toBe(8);
  });

  it('clamps to [min, max] after snapping', () => {
    expect(quantizeToStep(-5, 1, 16, 1)).toBe(1);
    expect(quantizeToStep(99, 1, 16, 1)).toBe(16);
  });

  it('guards a non-positive / NaN step by plain clamp (no grid)', () => {
    expect(quantizeToStep(3.7, 0, 10, 0)).toBe(3.7);
    expect(quantizeToStep(3.7, 0, 10, -1)).toBe(3.7);
    expect(quantizeToStep(3.7, 0, 10, Number.NaN)).toBe(3.7);
    expect(quantizeToStep(99, 0, 10, 0)).toBe(10); // still clamps
  });
});

describe('resolveModulatedParams — stepped mode (#2186)', () => {
  // A 0..1-style ramp over the integer `freq` param (min 1, max 16, step 1).
  // sawtooth rate-1: evalSource = 2·frac(τ) − 1 = 2τ − 1 over τ ∈ [0, 1).
  // center 8.5 + depth 7.5 · (2τ − 1) = 1 + 15τ → monotonic 1 → 16.
  // (max−min)=15 is a whole multiple of step 1, so every output incl. the rails
  // is on-grid.
  const rampMod = (): ParamModulation => ({
    paramKey: 'freq',
    enabled: true,
    sources: [lfo('sawtooth', 1)],
    depths: [7.5],
  });
  const rampCenter = { freq: 8.5 };

  it('a 0..1 ramp over an int param yields DISCRETE on-grid holds (1→2→3 …)', () => {
    const stepped = new Set(['freq']);
    const samples: number[] = [];
    const N = 60; // sample across [0, T)
    for (let i = 0; i < N; i++) {
      const t = (i / N) * T;
      const out = resolveModulatedParams({
        baseParams: {},
        modulations: { freq: rampMod() },
        paramDefs: PARAM_DEFS,
        center: rampCenter,
        timeSec: t,
        durationSec: T,
        steppedParams: stepped,
      });
      samples.push(out.freq);
    }

    // Every held value is an integer ON the grid (min + k·step, step = 1).
    for (const v of samples) {
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(1);
      expect(v).toBeLessThanOrEqual(16);
    }

    // The distinct values form a consecutive integer run (1,2,3,… no gaps,
    // no fractional intermediate values) as the ramp climbs.
    const distinct = [...new Set(samples)].sort((a, b) => a - b);
    expect(distinct.length).toBeGreaterThan(3); // it actually steps through several
    for (let i = 1; i < distinct.length; i++) {
      expect(distinct[i] - distinct[i - 1]).toBe(1);
    }

    // At least one pair of consecutive samples is equal → a genuine HOLD
    // (a continuous resolver would change every frame).
    let sawHold = false;
    for (let i = 1; i < samples.length; i++) {
      if (samples[i] === samples[i - 1]) {
        sawHold = true;
        break;
      }
    }
    expect(sawHold).toBe(true);
  });

  it('loop-seam parity preserved with stepped mode ON: value(0) === value(T)', () => {
    const stepped = new Set(['freq']);
    const args = {
      baseParams: {},
      modulations: { freq: rampMod() },
      paramDefs: PARAM_DEFS,
      center: rampCenter,
      durationSec: T,
      steppedParams: stepped,
    };
    const atStart = resolveModulatedParams({ ...args, timeSec: 0 });
    const atEnd = resolveModulatedParams({ ...args, timeSec: T });
    // Pure value-domain quantization of a seam-equal continuous value → exact.
    expect(atEnd.freq).toBe(atStart.freq);
  });

  it('smooth mode (NO opt-in) is byte-identical to the raw continuous resolve', () => {
    // Same modulation, no steppedParams → must equal evaluateParamAtTime exactly.
    const m = rampMod();
    for (const t of [0, 0.37, 1, 1.93, 2.5, T]) {
      const out = resolveModulatedParams({
        baseParams: {},
        modulations: { freq: m },
        paramDefs: PARAM_DEFS,
        center: rampCenter,
        timeSec: t,
        durationSec: T,
        // steppedParams intentionally omitted
      });
      const direct = evaluateParamAtTime(rampCenter.freq, 1, 16, m, t, T);
      expect(out.freq).toBe(direct); // toBe = byte-identical, not "close"
    }
  });

  it('an empty steppedParams set is also smooth (byte-identical)', () => {
    const m = rampMod();
    const out = resolveModulatedParams({
      baseParams: {},
      modulations: { freq: m },
      paramDefs: PARAM_DEFS,
      center: rampCenter,
      timeSec: 1.37,
      durationSec: T,
      steppedParams: new Set<string>(),
    });
    expect(out.freq).toBe(evaluateParamAtTime(rampCenter.freq, 1, 16, m, 1.37, T));
  });

  it('only opted-in params are quantized; others stay smooth in the same call', () => {
    // amp (step 0.5) opted in; freq NOT opted in → freq stays continuous.
    const out = resolveModulatedParams({
      baseParams: {},
      modulations: { amp: mod('amp'), freq: rampMod() },
      paramDefs: PARAM_DEFS,
      center: { amp: 5, freq: 8.5 },
      timeSec: 0.7,
      durationSec: T,
      steppedParams: new Set(['amp']),
    });
    // amp snapped to its 0.5 grid …
    expect(Math.round(out.amp / 0.5) * 0.5).toBeCloseTo(out.amp, 12);
    // … while freq is the raw continuous value (in general non-integer here).
    const freqDirect = evaluateParamAtTime(8.5, 1, 16, rampMod(), 0.7, T);
    expect(out.freq).toBe(freqDirect);
  });
});

// ── evalNoise determinism + bounded cache (pgen#2292) ──────────────────────────

describe('evalNoise determinism via memoized noise2D cache', () => {
  const DURATION = 4;
  const TAU_SAMPLES = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1.0];

  function sampleNoiseSrc(src: NoiseSource): number[] {
    return TAU_SAMPLES.map((tau) => evalSource(src, tau * DURATION, DURATION));
  }

  it('repeated calls for the same seed return byte-identical output (warm cache)', () => {
    const src = noise(2, 1, 42);
    const first = sampleNoiseSrc(src);
    const second = sampleNoiseSrc(src);
    expect(second).toEqual(first);
  });

  it('cold-cache rebuild produces byte-identical output (evict then re-sample)', () => {
    const src = noise(2, 1, 99);
    const before = sampleNoiseSrc(src);
    _clearNoiseCacheForTest();
    const after = sampleNoiseSrc(src);
    expect(after).toEqual(before);
  });

  it('different seeds produce different outputs', () => {
    const a = sampleNoiseSrc(noise(2, 1, 1));
    const b = sampleNoiseSrc(noise(2, 1, 2));
    // At least some samples differ — seeds are independent
    expect(a).not.toEqual(b);
  });

  it('call-order independence: interleaved seeds give same results as sequential', () => {
    _clearNoiseCacheForTest();
    const srcA = noise(2, 1, 10);
    const srcB = noise(2, 1, 20);
    // Sequential: all of A then all of B
    _clearNoiseCacheForTest();
    const seqA = sampleNoiseSrc(srcA);
    const seqB = sampleNoiseSrc(srcB);
    // Interleaved: A, B, A, B …
    _clearNoiseCacheForTest();
    const interleavedA: number[] = [];
    const interleavedB: number[] = [];
    for (const tau of TAU_SAMPLES) {
      interleavedA.push(evalSource(srcA, tau * DURATION, DURATION));
      interleavedB.push(evalSource(srcB, tau * DURATION, DURATION));
    }
    expect(interleavedA).toEqual(seqA);
    expect(interleavedB).toEqual(seqB);
  });

  it('cache eviction beyond NOISE_CACHE_MAX still produces correct output', () => {
    _clearNoiseCacheForTest();
    const src = noise(2, 1, 77);
    const before = sampleNoiseSrc(src);
    // Fill cache past the cap using unique seeds to trigger eviction of seed 77
    _clearNoiseCacheForTest();
    for (let i = 0; i < NOISE_CACHE_MAX; i++) {
      evalSource(noise(2, 1, 1000 + i), 0, DURATION);
    }
    // seed 77 was never cached in the new batch; add it while cache is already at cap
    const after = sampleNoiseSrc(src);
    expect(after).toEqual(before);
  });
});
