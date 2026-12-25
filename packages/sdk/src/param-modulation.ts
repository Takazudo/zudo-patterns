/**
 * Param Modulation — core modulation engine (Wave 1a, pgen#2049).
 *
 * Drives a static pattern's existing slider params over time via
 * modular-synth-style control-voltage (CV) sources: an LFO, a periodic noise
 * source, or an attack/release (AR) envelope. The engine is a deterministic,
 * pure function of (center, min, max, modulation, timeSec, durationSec) — it
 * RECEIVES the center value (it does not compute it; see architecture spec §3)
 * and never consumes from any pattern's `rand` stream. The noise source's PRNG
 * is derived solely from its `seed`, so modulating one param can never shift
 * another seeded base.
 *
 * This is the single source of truth for the per-source seamless-loop formulas
 * (spec §4): the CPU export path, the GPU dispatch path, and the viewer all
 * call `evaluateParamAtTime` / `evalSource`.
 *
 * See docs/param-modulation-architecture.md.
 */

import { getModulationProfile } from './modulation-profile.js';
import { createNoise2D } from './noise.js';
import { createRandom } from './seeded-random.js';
import type { ParamDef, SliderParamDef } from './types.js';

/** Stable discriminant for the source union. */
export type ModSourceKind = 'lfo' | 'noise' | 'arEnv' | 'ramp';

/** The four LFO shapes. */
export type LfoWaveform = 'sine' | 'triangle' | 'sawtooth' | 'square';

/** Per-segment curve shape for the AR envelope. */
export type EnvCurve = 'linear' | 'exp' | 'log';

/**
 * One CV source. `kind` discriminates the union. Every source produces a
 * unit-ish bipolar signal in roughly [-1, 1] (LFO, noise) or [0, 1] (AR
 * envelope); the per-source `depth` (see ParamModulation) scales it into
 * the param's slider units. See §4 for the exact per-kind formula.
 */
export type ModSource = LfoSource | NoiseSource | ArEnvSource | RampSource;

export interface LfoSource {
  kind: 'lfo';
  waveform: LfoWaveform;
  /**
   * Oscillation rate in **cycles-per-loop** (NOT Hz). An integer value is
   * the seamless-loop guarantee: the waveform completes a whole number of
   * cycles over the loop period T, so source(0) === source(T). Stored as a
   * number; the engine rounds to the nearest integer for sine/triangle and
   * MUST round for sawtooth/square (see §4.1 seam note). Range [1, 16].
   */
  rate: number;
  /**
   * Phase offset in **cycles** (0..1, wraps). Required so a quadrature pair
   * — e.g. the legacy drift `(cos 2πt/T, sin 2πt/T)` motion — can be built
   * from two LFO sources on two paired sliders (X: phase 0, Y: phase 0.25).
   * Default 0.
   */
  phase: number;
}

export interface NoiseSource {
  kind: 'noise';
  /**
   * Loop radius in 2D noise space. The source samples 2D simplex noise on a
   * circle of this radius (see §4.2). Larger radius ⇒ the loop traverses
   * more of the noise field ⇒ more variation per loop. Range [0.1, 8].
   */
  radius: number;
  /**
   * Frequency multiplier applied to the circle coordinates before sampling.
   * Higher scale ⇒ faster spatial variation. Range [0.1, 8]. Default 1.
   */
  scale: number;
  /**
   * Integer seed that selects the noise field (permutation table). Lets two
   * noise sources on the same param de-correlate. Default 0.
   */
  seed: number;
}

export interface ArEnvSource {
  kind: 'arEnv';
  /** Attack fraction of the loop period, in [0, 1]. attack + release ≤ 1. */
  attack: number;
  /** Release fraction of the loop period, in [0, 1]. */
  release: number;
  /** Curve shape for the attack segment. */
  attackCurve: EnvCurve;
  /** Curve shape for the release segment. */
  releaseCurve: EnvCurve;
  /**
   * Curve sharpness for exp/log segments. 0 ≈ linear; higher = sharper knee.
   * Ignored when the segment curve is 'linear'. Range [0, 8], default 2.
   */
  curveAmount: number;
}

/**
 * One-shot ramp source (pgen#2209). Unlike the LFO/noise/AR sources, the ramp is
 * **intentionally NOT seamless** — it rises from a base to a top across a
 * CSS-cubic-bézier ease, holds at the top, then dead-holds at the base. The
 * four phases are loop FRACTIONS (like AR-Env attack/release), NOT seconds; see
 * the §4 formula in `evalRamp`. Output is [0, 1] except an overshoot easing
 * (control points with y > 1, e.g. a "back" curve) can push the ramp phase
 * above 1 — downstream param-clamp handles it.
 */
export interface RampSource {
  kind: 'ramp';
  /**
   * The cubic-bézier control points `[x1, y1, x2, y2]` (CSS `cubic-bezier()`
   * convention; the curve's endpoints are fixed at (0,0) and (1,1)). y1/y2 may
   * exceed [0, 1] for overshoot/anticipation curves.
   */
  controlPoints: [number, number, number, number];
  /** Phase-1 hold-at-base fraction of the loop, in [0, 1]. */
  delay: number;
  /** Phase-2 eased-rise fraction of the loop, in [0, 1]. Must be > 0 to rise. */
  ramp: number;
  /** Phase-3 hold-at-top fraction of the loop, in [0, 1]. */
  stay: number;
  /**
   * Optional stair-step quantization of the eased rise: when present and > 0,
   * the eased progress is snapped to `floor(p·steps)/steps`. Omitted ⇒ smooth.
   */
  steps?: number;
}

/**
 * Binds one slider param on one layer to up to MAX_MOD_SOURCES CV sources. The
 * summed source signal is scaled by each source's depth and added to the param's
 * center value (§3), then re-clamped to [min, max] (§5). Every `type: 'slider'`
 * param is a valid target.
 */
export interface ParamModulation {
  /** Slider param key — must match a `SliderParamDef.key` (any slider). */
  paramKey: string;
  /** Whether this modulation is active. When false, the param stays static. */
  enabled: boolean;
  /**
   * Ordered source list. `sources[i]` is scaled by `depths[i]`. Length is
   * 1..MAX_MOD_SOURCES; arrays are kept parallel (NOT nested) so depth edits
   * never reorder/recreate source objects in undo history.
   */
  sources: ModSource[];
  /**
   * Per-source depth in **slider units** (NOT a fraction of the range). A
   * depth of 2 on a [0, 10] slider swings ±2 around center. Parallel to
   * `sources`; `depths.length === sources.length`. Negative depth inverts.
   */
  depths: number[];
}

/** Hard cap on sources per param — see §5. */
export const MAX_MOD_SOURCES = 3;

// ── Internal math helpers ──────────────────────────────────────────────────

/**
 * Normalized loop phase τ = frac(timeSec / durationSec) ∈ [0, 1).
 *
 * Wrapping τ is what makes every source seamless with EXACT equality: both
 * `timeSec === 0` and `timeSec === durationSec` map to `τ === 0`, so each
 * per-source formula hits an identical value at both loop endpoints with no
 * float epsilon. For the AR envelope this wrap also satisfies the spec §4.3
 * force-clamp invariant implicitly — at the wrap τ returns to 0, where the
 * envelope contributes exactly 0 (= attack-start value).
 *
 * Guards durationSec ≤ 0 by anchoring to τ = 0 (the t=0 sample).
 */
function loopPhase(timeSec: number, durationSec: number): number {
  if (durationSec <= 0) return 0;
  const tau = timeSec / durationSec;
  return tau - Math.floor(tau);
}

const TWO_PI = Math.PI * 2;

/**
 * Per-segment curve mapping in [0, 1] → [0, 1] (spec §4.3).
 * `linear` (or curveAmount === 0) is the identity; `exp` is ease-in
 * (slow→fast); `log` is ease-out (fast→slow). k = curveAmount.
 */
function curve(u: number, shape: EnvCurve, curveAmount: number): number {
  // k = 0 degenerates all three to linear (and avoids div-by-zero).
  if (shape === 'linear' || curveAmount === 0) return u;
  const k = curveAmount;
  if (shape === 'exp') {
    return (Math.exp(k * u) - 1) / (Math.exp(k) - 1);
  }
  // 'log'
  return Math.log(1 + k * u) / Math.log(1 + k);
}

/**
 * LFO signal at normalized loop phase τ (spec §4.1). `rate` is rounded to the
 * nearest integer (seam guarantee) before use; `phase` is in cycles.
 */
function evalLfo(source: LfoSource, tau: number): number {
  const rate = Math.round(source.rate);
  // Per-cycle phase in cycles, then to radians for the continuous waveforms.
  const cyclePhase = rate * tau + source.phase;
  const theta = TWO_PI * cyclePhase;
  switch (source.waveform) {
    case 'sine':
      return Math.sin(theta);
    case 'triangle':
      // 2/π · asin(sin θ) — continuous, periodic, range [-1, 1].
      return (2 / Math.PI) * Math.asin(Math.sin(theta));
    case 'sawtooth': {
      // 2·frac(rate·τ + phase) − 1 — value-seamless at integer rate.
      const f = cyclePhase - Math.floor(cyclePhase);
      return 2 * f - 1;
    }
    case 'square': {
      const s = Math.sin(theta);
      // Treat 0 → +1.
      return s >= 0 ? 1 : -1;
    }
  }
}

/**
 * Bounded in-memory cache for evalNoise: keyed by the exact numeric seed.
 * Cap at NOISE_CACHE_MAX entries to prevent unbounded growth in long sessions.
 * Eviction is safe: createNoise2D(createRandom(seed)) is deterministic, so a
 * rebuilt instance always produces byte-identical output for the same inputs.
 */
/** @internal */ export const NOISE_CACHE_MAX = 64;
const noiseCache = new Map<number, ReturnType<typeof createNoise2D>>();

/** @internal Clear the noise cache. Exposed only for testing. */
export function _clearNoiseCacheForTest(): void {
  noiseCache.clear();
}

function getOrCreateNoise2D(seed: number): ReturnType<typeof createNoise2D> {
  const cached = noiseCache.get(seed);
  if (cached) return cached;
  if (noiseCache.size >= NOISE_CACHE_MAX) {
    // Evict the oldest entry (Map preserves insertion order).
    const firstKey = noiseCache.keys().next().value;
    noiseCache.delete(firstKey!);
  }
  const fn = createNoise2D(createRandom(seed));
  noiseCache.set(seed, fn);
  return fn;
}

/**
 * Periodic noise signal at normalized loop phase τ (spec §4.2). Samples 2D
 * simplex noise on a closed circle of radius `radius·scale` so the sample at
 * τ=0 and τ=1 coincide ⇒ seamless regardless of radius/scale/seed.
 *
 * Deterministic + self-contained: the PRNG is derived solely from `seed`, so
 * this never consumes from any external `rand` stream.
 */
function evalNoise(source: NoiseSource, tau: number): number {
  const noise2D = getOrCreateNoise2D(source.seed);
  const angle = TWO_PI * tau;
  const sampleX = source.radius * Math.cos(angle) * source.scale;
  const sampleY = source.radius * Math.sin(angle) * source.scale;
  return noise2D(sampleX, sampleY);
}

/**
 * AR-envelope signal at normalized loop phase τ (spec §4.3), output range
 * [0, 1]. Re-triggers every loop (fires at τ=0). The release-end value is
 * force-clamped to the attack-start value (= 0) so s(τ→1) === s(0); under the
 * τ-wrap in `loopPhase` this clamp is satisfied implicitly (τ wraps to 0 where
 * the envelope is exactly 0). A defensive [0, 1] clamp guards float drift in
 * exp/log near the boundaries.
 */
function evalArEnv(source: ArEnvSource, tau: number): number {
  const a = source.attack;
  const r = source.release;
  let e: number;
  if (a > 0 && tau < a) {
    // attack: 0 → 1
    const u = tau / a;
    e = curve(u, source.attackCurve, source.curveAmount);
  } else if (r > 0 && tau < a + r) {
    // release: 1 → 0
    const u = (tau - a) / r;
    e = 1 - curve(u, source.releaseCurve, source.curveAmount);
  } else {
    // hold: 0
    e = 0;
  }
  // Defensive clamp against float drift in exp/log near boundaries.
  if (e < 0) return 0;
  if (e > 1) return 1;
  return e;
}

/**
 * CSS-compatible cubic-bézier easing solver (pgen#2209). Returns a function
 * `(p) => y` mapping a progress `p ∈ [0, 1]` to the eased value, where the
 * curve passes through (0,0) and (1,1) with control points (x1,y1), (x2,y2) —
 * exactly like the CSS `cubic-bezier(x1, y1, x2, y2)` timing function.
 *
 * The solve maps the requested x (= `p`) to the bézier parameter `t`, then
 * evaluates y(t). x→t uses Newton-Raphson (8 iterations) with a bisection
 * fallback. The bisection loop is **capped at 20 iterations** (the WebKit
 * UnitBezier uses a similar cap) so a pathological derivative can never spin
 * forever. Input is clamped (`p ≤ 0 → 0`, `p ≥ 1 → 1`); the output y is NOT
 * clamped, so overshoot curves (y1/y2 outside [0, 1]) can return y > 1 or < 0.
 *
 * Pure + deterministic — no `Math.random()`.
 */
export function cubicBezier(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): (p: number) => number {
  // Polynomial coefficients (a,b,c) for the cubic with P0=(0,0), P3=(1,1):
  //   B(t) = ((a·t + b)·t + c)·t,   per axis.
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;

  const sampleX = (t: number): number => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t: number): number => ((ay * t + by) * t + cy) * t;
  const sampleDerivativeX = (t: number): number => (3 * ax * t + 2 * bx) * t + cx;

  const solveT = (x: number): number => {
    // Newton-Raphson: refine the guess t (seeded at x) toward sampleX(t) === x.
    let t = x;
    for (let i = 0; i < 8; i++) {
      const xAtT = sampleX(t) - x;
      const d = sampleDerivativeX(t);
      if (d === 0) break;
      t -= xAtT / d;
    }
    // Bisection fallback when Newton failed to converge. CAPPED at 20 iters so
    // a flat-derivative / pathological curve can never spin forever.
    let lo = 0;
    let hi = 1;
    if (t < lo) return lo;
    if (t > hi) return hi;
    for (let i = 0; i < 20 && lo < hi; i++) {
      const xAtT = sampleX(t);
      if (Math.abs(xAtT - x) < 1e-7) break;
      if (xAtT < x) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
    return t;
  };

  return (p: number): number => {
    if (p <= 0) return 0;
    if (p >= 1) return 1;
    return sampleY(solveT(p));
  };
}

/**
 * One-shot ramp signal at normalized loop phase τ (spec §4, pgen#2209). τ ∈ [0, 1).
 * Intentionally NON-seamless — four loop-fraction phases:
 *
 *   0 ≤ τ < delay                  → 0    (hold at base)
 *   delay ≤ τ < delay+ramp         → ease((τ−delay)/ramp)  (eased rise)
 *   delay+ramp ≤ τ < delay+ramp+stay → 1  (hold at top)
 *   τ ≥ delay+ramp+stay            → 0    (dead-hold at base; snap-back done)
 *
 * `ease` is the cubic-bézier from `controlPoints`. When `steps` is present the
 * EASED value is quantized to `floor(e·steps)/steps` (with `e ≤ 0 → 0` /
 * `e ≥ 1 → 1` guards — the same guards `cubicBezier` applies to its input;
 * they are meaningful here because an overshoot ease can leave [0, 1]).
 *
 * Defensive `ramp > 0` guard (mirrors `evalArEnv`'s `a > 0 &&`) so a zero or
 * negative `ramp` never divides by zero — it collapses the rise phase, leaving
 * delay → top hold → dead base. Pure + deterministic — no `Math.random()`.
 */
function evalRamp(source: RampSource, tau: number): number {
  const { delay, ramp, stay } = source;
  const rampEnd = delay + ramp;
  const stayEnd = rampEnd + stay;
  if (tau < delay) {
    // phase 1: hold at base
    return 0;
  }
  if (ramp > 0 && tau < rampEnd) {
    // phase 2: eased rise from base → top
    const [x1, y1, x2, y2] = source.controlPoints;
    const ease = cubicBezier(x1, y1, x2, y2);
    const e = ease((tau - delay) / ramp);
    if (source.steps !== undefined && source.steps > 0) {
      // Quantize the EASED value (the p-guards are only meaningful here, since
      // an overshoot ease can leave [0, 1]; linear progress never reaches 1).
      if (e <= 0) return 0;
      if (e >= 1) return 1;
      return Math.floor(e * source.steps) / source.steps;
    }
    return e;
  }
  if (tau < stayEnd) {
    // phase 3: hold at top
    return 1;
  }
  // phase 4: dead-hold at base
  return 0;
}

/**
 * Evaluate a single CV source at `timeSec` within a loop of `durationSec`.
 * Returns the raw source signal (LFO/noise ≈ [-1, 1], AR [0, 1]); the caller
 * scales by the per-source depth. Shared across CPU export, GPU dispatch, and
 * viewer (spec §8). Deterministic + pure — no `Math.random()`.
 */
export function evalSource(source: ModSource, timeSec: number, durationSec: number): number {
  const tau = loopPhase(timeSec, durationSec);
  switch (source.kind) {
    case 'lfo':
      return evalLfo(source, tau);
    case 'noise':
      return evalNoise(source, tau);
    case 'arEnv':
      return evalArEnv(source, tau);
    case 'ramp':
      return evalRamp(source, tau);
  }
}

function clampValue(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * Snap a continuous value to the slider's `step` grid (stepped / sample-and-hold
 * resolution, pgen#2186). This is VALUE-domain quantization, not time-domain S&H:
 *
 *   quantized = clamp(min + round((value − min) / step) · step, min, max)
 *
 * Because it is a pure, stateless function of `value`, the seamless-loop
 * guarantee is preserved for free — the continuous resolver already yields a
 * bit-identical value at the seam (`value(0) === value(T)` via the τ-wrap), so
 * `quantize(value(0)) === quantize(value(T))` holds exactly. The discrete
 * "holds" emerge as plateaus where the continuous signal sits within ±step/2 of
 * a grid point; the engine never carries state between frames.
 *
 * Guards a non-positive / NaN `step` by falling back to a plain clamp (no grid).
 * Note: when `(max − min)` is not an exact multiple of `step`, rounding near a
 * rail can land the value on the rail itself (off-grid) — that is the clamp
 * winning over the grid, which is the intended boundary behavior.
 */
export function quantizeToStep(
  value: number,
  min: number,
  max: number,
  step: number,
): number {
  if (!(step > 0)) return clampValue(value, min, max);
  const quantized = min + Math.round((value - min) / step) * step;
  return clampValue(quantized, min, max);
}

/**
 * Evaluate a slider param at a given time (spec §5).
 *
 * Signature: evaluateParamAtTime(center, min, max, modulation, timeSec, durationSec) => number
 * (extends the issue's `evaluateParamAtTime(center, modulation, timeSec, durationSec)` with
 * the slider's `min`/`max` because the §5 clamp requires them.)
 *
 * Returns `clamp(center + Σ depths[i]·source_i(t), min, max)`. The engine
 * RECEIVES `center` (§3) — it does not compute it. When the modulation is
 * disabled, has no sources, or has all-zero depths, the result is the static
 * `clamp(center, min, max)`. Deterministic + pure; never touches an external
 * `rand` stream.
 */
export function evaluateParamAtTime(
  center: number,
  min: number,
  max: number,
  modulation: ParamModulation | undefined,
  timeSec: number,
  durationSec: number,
): number {
  if (!modulation || !modulation.enabled || modulation.sources.length === 0) {
    return clampValue(center, min, max);
  }
  let sum = center;
  // Parallel arrays; iterate the shorter length so a malformed (mismatched)
  // pair never reads `undefined`. The parser keeps them equal length.
  const n = Math.min(modulation.sources.length, modulation.depths.length);
  for (let i = 0; i < n; i++) {
    const depth = modulation.depths[i];
    if (depth === 0) continue;
    sum += depth * evalSource(modulation.sources[i], timeSec, durationSec);
  }
  return clampValue(sum, min, max);
}

// ── Render-path plumbing (Wave 2, pgen#2051) ────────────────────────────────────
//
// The two functions below are the single shared surface every render path
// (CPU export, GPU dispatch, viewer) calls so the §4/§5 formulas and the
// GPU-eligibility predicate are computed identically everywhere (spec §6, §8).

/**
 * True iff `m` is structurally usable by the render path: a non-null value whose
 * `sources`/`depths` are arrays. `parseOgpConfig` (pgen#2058) carries the
 * `modulations` map through WITHOUT deep validation (ogp-config.ts) — only the
 * composer path runs `validateModulations` — so a hand-authored / programmatic
 * OGP config can hold a malformed entry (e.g. `{"x": null}` or an `enabled`
 * entry missing `sources`). This is the guard that makes the documented "render
 * path silently ignores malformed entries" contract actually hold: failing
 * entries are skipped, not dereferenced. Empty arrays are VALID and handled
 * downstream — do not filter them here, or byte-stability for valid configs
 * breaks.
 */
function isStructurallyValidModulation(m: ParamModulation | undefined): boolean {
  return m != null && Array.isArray(m.sources) && Array.isArray(m.depths);
}

/**
 * True iff at least one modulation on this layer is "active": enabled, bound to
 * a slider param (ANY `type: 'slider'` def), with ≥1 source AND at least one
 * non-zero depth (spec §6.1). Per-LAYER — compute once per render tick, NOT per
 * pixel.
 *
 * `paramDefs` is the active pattern's param definition list (used to confirm a
 * modulation targets a real slider param — defense-in-depth against a persisted
 * modulation whose param was removed). Every slider is a valid modulation
 * target; only non-slider defs (select/toggle) and unknown keys are rejected.
 */
export function hasActiveModulation(
  paramDefs: ParamDef[] | undefined,
  modulations: Record<string, ParamModulation> | undefined,
): boolean {
  if (!modulations) return false;
  const sliderKeys = new Set(
    (paramDefs ?? [])
      .filter(
        (d): d is SliderParamDef => d.type === 'slider',
      )
      .map((d) => d.key),
  );
  for (const key of Object.keys(modulations)) {
    const m = modulations[key];
    if (!isStructurallyValidModulation(m)) continue;
    if (!m.enabled) continue;
    if (!sliderKeys.has(m.paramKey)) continue;
    if (m.sources.length === 0) continue;
    if (m.depths.every((d) => d === 0)) continue;
    return true;
  }
  return false;
}

/**
 * Per-frame param resolver shared by the CPU export pre-pass, the GPU dispatch
 * path, and the viewer (spec §8). For each slider that carries an active
 * modulation, computes `evaluateParamAtTime(center[key], min, max, mod,
 * timeSec, durationSec)` and writes the result onto a shallow copy of
 * `baseParams`. Every other key passes through untouched.
 *
 * Center contract (spec §3): the CALLER supplies `center` already resolved as
 * "user-set `params[key]` else seed-effective `getEffectiveParams(slug)[key]`".
 * The simplest correct caller does `center = { ...getEffectiveParams(seed, …),
 * ...(params ?? {}) }` so user-set values win. This function does NOT compute
 * the center — it only applies the modulation around it.
 *
 * Byte-stability guarantee (spec §7/§8): when NO key has an active modulation,
 * the returned map is value-identical to `baseParams` (only actively-modulated
 * slider keys are written), so a no-modulation render is unchanged from today.
 *
 * Profile-based routing (pgen#2191): each modulated slider is routed by its
 * `getModulationProfile(def)` (modulation-profile.ts) — this is the SINGLE
 * chokepoint, so the viewer, composer, and CLI/OGP/export renderer all inherit
 * it automatically:
 *   - 'smooth'      → continuous interpolated value (unchanged from §5).
 *   - 'stepped'     → value-domain quantize to the slider's `step` grid.
 *   - 'structural'  → FORCED quantize (sample-and-hold) — ALWAYS on-grid, even
 *                     when a caller omits the key from `steppedParams`. A
 *                     structural param can NEVER resolve to an off-grid value.
 *   - 'granularity' → continuous (smooth "zoom-breathing"), NOT quantized.
 *
 * Stepped / sample-and-hold (pgen#2186): `steppedParams` is now an EXPLICIT
 * force-stepped OVERRIDE that UNIONS with the profile-derived stepped/structural
 * set — a key in it is quantized even if its profile is 'stepped'-eligible only
 * by virtue of being listed (it does NOT force-quantize a 'granularity' param;
 * granularity stays continuous, and 'structural' is already always-on). With no
 * opt-in AND a 'smooth' profile the resolved value is the smooth continuous
 * signal, byte-identical to today. Value-domain quantization is a pure, stateless
 * function of the resolved value, so the seamless-loop guarantee survives for
 * free (quantize(value(0)) === quantize(value(T))).
 *
 * NOTE for the UI subs (pgen#2192/pgen#2193): the "conservative default source rate" the
 * epic mentions for structural/granularity is a BINDING-CREATION default (a UI
 * concern), NOT a resolver concern — this resolver resolves at whatever source
 * rate it is given.
 *
 * Pure + deterministic — never touches an external `rand` stream.
 */
export interface ResolveModulatedParamsArgs {
  /** The static param map fed to `generate()` / `buildUniforms()` today. */
  baseParams: Record<string, number> | undefined;
  /** Persisted per-param modulation bindings (keyed by paramKey), or undefined. */
  modulations: Record<string, ParamModulation> | undefined;
  /** Active pattern's param definitions — supplies min/max for each slider. */
  paramDefs: ParamDef[] | undefined;
  /**
   * The modulation center per spec §3, keyed by paramKey. Caller resolves
   * "user-set else seed-effective" before calling. Missing keys fall back to
   * the slider's `defaultValue`.
   */
  center: Record<string, number>;
  /** Wall-clock seconds within the current loop. */
  timeSec: number;
  /** Loop period in seconds (`AnimationConfig.durationMs / 1000`, default 4). */
  durationSec: number;
  /**
   * EXPLICIT force-stepped override set of `paramKey`s, UNIONED with the
   * profile-derived stepped/structural routing (pgen#2191). A key here is quantized
   * to the slider's `step` grid even if its `getModulationProfile` would
   * otherwise be 'smooth'. Profile-based routing is the DEFAULT now, so this is
   * rarely needed — 'stepped'/'structural' params already quantize without it,
   * and listing a 'granularity' param here does NOT force it (granularity stays
   * continuous). Keyed by `mod.paramKey` (the slider the modulation drives), not
   * the `modulations` map key.
   */
  steppedParams?: ReadonlySet<string>;
}

export function resolveModulatedParams(
  args: ResolveModulatedParamsArgs,
): Record<string, number> {
  const { baseParams, modulations, paramDefs, center, timeSec, durationSec, steppedParams } = args;
  const result: Record<string, number> = { ...(baseParams ?? {}) };
  if (!modulations || !paramDefs) return result;

  // Index slider defs by key once so each modulated key is an O(1) lookup.
  // Every slider is a valid modulation target; non-slider defs are skipped.
  const sliderByKey = new Map<string, SliderParamDef>();
  for (const d of paramDefs) {
    if (d.type === 'slider') {
      sliderByKey.set(d.key, d);
    }
  }

  for (const key of Object.keys(modulations)) {
    const mod = modulations[key];
    if (!isStructurallyValidModulation(mod)) continue;
    if (!mod.enabled) continue;
    const slider = sliderByKey.get(mod.paramKey);
    // Drop modulations targeting a non-existent slider (or a non-slider param).
    if (!slider) continue;
    const centerValue = center[mod.paramKey] ?? slider.defaultValue;
    let value = evaluateParamAtTime(
      centerValue,
      slider.min,
      slider.max,
      mod,
      timeSec,
      durationSec,
    );
    // Profile-based routing (pgen#2191) — the single chokepoint all three render
    // paths inherit. 'stepped'/'structural' snap to the slider's step grid;
    // 'structural' is FORCED (always on-grid, never smooth); 'granularity' and
    // 'smooth' stay continuous. `steppedParams` force-unions extra keys onto the
    // quantized set (pgen#2186), but never overrides 'granularity' continuity.
    // Value-domain quantize is pure + stateless ⇒ the loop seam stays seamless.
    const profile = getModulationProfile(slider);
    const quantize =
      profile === 'structural' ||
      profile === 'stepped' ||
      (steppedParams?.has(mod.paramKey) === true && profile !== 'granularity');
    if (quantize) {
      value = quantizeToStep(value, slider.min, slider.max, slider.step);
    }
    result[mod.paramKey] = value;
  }

  return result;
}
