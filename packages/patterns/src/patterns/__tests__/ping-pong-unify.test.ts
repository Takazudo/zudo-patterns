/**
 * Param-modulation unification (pgen#2067) — ping-pong.
 *
 * Motion carrier is the `playhead` param (seconds), NOT `speed`. The pattern is
 * static-unless-modulated: `generate()` no longer reads `options.timeSec`; both
 * the simulation step count AND the alpha envelope key off `playhead`. At
 * playhead=0 (default) it renders a still frame. The hamon/ripplePhase model.
 *
 * CPU-vs-CPU acceptance tests (no browser):
 *
 *   (a) Byte-stable static: unified `ping-pong` with default params and NO
 *       modulation renders byte-identical to the captured pre-epic static
 *       `ping-pong` baseline. This is the STOP gate.
 *
 *   (b) Default-preset parity (BYTE-EQUALITY gate — see note below): unified +
 *       defaultPreset (playhead center 0) at frame f is byte-identical to the
 *       same pattern with `playhead` manually set to the resolved LFO value.
 *       Both paths feed the identical numeric `playhead` into the SAME
 *       re-simulation, so the gate is byte-equality.
 *
 *   (d) Static gate: undefined === empty === disabled === static baseline.
 *
 * Test-b gate decision (B-6 confirms): BYTE-EQUALITY. The modulation resolver
 * (`resolveModulatedParams` → `evaluateParamAtTime` → `evalSource`) is a pure
 * function of (center, depth, source, timeSec, durationSec). Manual injection
 * sets `params.playhead = 0 + depth·evalSource(src, timeSec, T)` and the preset
 * path computes `clamp(0 + depth·evalSource(src, timeSec, T))` — with the SAME
 * center (0). `getParam` clamps the manual value to the identical [min,max]
 * bound. So `generate()` receives a bit-identical `playhead` in both paths,
 * re-simulates identically, and the pixel output is byte-identical. ping-pong
 * re-simulates from t=0 each frame, but that simulation is downstream of the
 * (identical) resolved param, so the re-sim does NOT break byte-equality.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createCanvas } from 'canvas';
import {
  createRandom,
  getEffectiveParams,
  hasActiveModulation,
  resolveModulatedParams,
  evalSource,
  timeSecForFrame,
  type ColorScheme,
  type ParamModulation,
  type PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { pingPong } from '../ping-pong.js';

const FIXTURE_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'ping-pong-unify-baseline.json',
);
interface Baseline {
  seed: number;
  fps: number;
  durationMs: number;
  scheme: ColorScheme;
  static: Record<string, string>;
  driftFrameIndices: number[];
}
const fx = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as Baseline;

const SCHEME = fx.scheme;
const SEED = fx.seed;
const FPS = fx.fps;
const T = fx.durationMs / 1000;
const SIZES: [number, number][] = [
  [1280, 600],
  [400, 400],
];

function sha256(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

/**
 * Render returning the raw RGBA buffer (for pixel-level loop-coverage checks),
 * driving the MANUAL playhead path (no modulation). Test (b) proves the preset
 * path is byte-identical to manual injection, so manual injection of the
 * sawtooth value `DURATION·frac(τ) − DURATION/2` reproduces the default preset
 * frame-for-frame while letting us synthesize any fractional τ directly.
 */
function renderBuffer(width: number, height: number, playhead: number): Uint8Array {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const opts: PatternOptions = {
    width,
    height,
    rand: createRandom(SEED),
    colorScheme: SCHEME,
    params: { playhead },
  };
  pingPong.generate(ctx, opts);
  return new Uint8Array(canvas.toBuffer('raw'));
}

/** Count pixels that differ from the background colour (palette[0]). */
function nonBgPixelCount(buf: Uint8Array, bgHex: string): number {
  const r = parseInt(bgHex.slice(1, 3), 16);
  const g = parseInt(bgHex.slice(3, 5), 16);
  const b = parseInt(bgHex.slice(5, 7), 16);
  let count = 0;
  for (let i = 0; i < buf.length; i += 4) {
    // node-canvas raw buffer byte order is BGRA on little-endian hosts; compare
    // the three colour channels in a channel-order-agnostic way by testing the
    // set {buf[i], buf[i+1], buf[i+2]} against {b,g,r} via direct match — any
    // non-background pixel will differ in at least one channel either way.
    if (buf[i] !== b || buf[i + 1] !== g || buf[i + 2] !== r) {
      // Guard against the alternate (RGBA) ordering: only count when it also
      // doesn't match the RGB interpretation.
      if (buf[i] !== r || buf[i + 1] !== g || buf[i + 2] !== b) count++;
    }
  }
  return count;
}

/** Mean-squared error between two equal-length RGBA buffers. */
function mse(a: Uint8Array, b: Uint8Array): number {
  let acc = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i]! - b[i]!;
    acc += d * d;
  }
  return acc / a.length;
}

function render(
  width: number,
  height: number,
  params: Record<string, number> | undefined,
  frameIndex: number | undefined,
  modulations: Record<string, ParamModulation> | undefined,
): string {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const timeSec = frameIndex === undefined ? undefined : timeSecForFrame(frameIndex, FPS);

  let effective = params;
  if (modulations && hasActiveModulation(pingPong.paramDefs, modulations)) {
    const center = {
      ...getEffectiveParams(SEED, pingPong.paramDefs ?? [], createRandom),
      ...(params ?? {}),
    };
    effective = resolveModulatedParams({
      baseParams: params,
      modulations,
      paramDefs: pingPong.paramDefs,
      center,
      timeSec: timeSec ?? 0,
      durationSec: T,
    });
  }

  const opts: PatternOptions = {
    width,
    height,
    rand: createRandom(SEED),
    colorScheme: SCHEME,
    params: effective,
    ...(frameIndex === undefined ? {} : { frameIndex, timeSec }),
  };
  pingPong.generate(ctx, opts);
  return sha256(new Uint8Array(canvas.toBuffer('raw')));
}

describe('ping-pong unification (#2067)', () => {
  it('exposes the 6-param list: 4 static + granularity + playhead', () => {
    const keys = (pingPong.paramDefs ?? []).map((d) => d.key);
    expect(keys).toEqual(['count', 'minRadius', 'maxRadius', 'speed', 'granularity', 'playhead']);
    // speed is a regular slider.
    const speedDef = (pingPong.paramDefs ?? []).find((p) => p.key === 'speed');
    expect(speedDef?.type).toBe('slider');
    // granularity slider: B-tmp M1, default 1.
    const gran = (pingPong.paramDefs ?? []).find((p) => p.key === 'granularity');
    expect(gran?.type).toBe('slider');
    expect(gran?.type === 'slider' && (gran as { granularity?: boolean }).granularity).toBe(true);
    expect(gran?.type === 'slider' && (gran as { defaultValue?: number }).defaultValue).toBe(1);
    // playhead is the motion carrier: slider, centered on its 0 default.
    const playheadDef = (pingPong.paramDefs ?? []).find((p) => p.key === 'playhead');
    expect(playheadDef?.type).toBe('slider');
    expect(playheadDef?.type === 'slider' && playheadDef.defaultValue).toBe(0);
  });

  it('ships an active default modulation preset for playhead (sawtooth)', () => {
    const preset = pingPong.defaultModulations;
    expect(preset).toBeDefined();
    expect(hasActiveModulation(pingPong.paramDefs, preset)).toBe(true);
    // The preset drives ONLY the playhead.
    expect(Object.keys(preset!)).toEqual(['playhead']);
    const src = preset!.playhead.sources[0];
    expect(src).toMatchObject({ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 });
    expect(preset!.playhead.depths.length).toBe(1);
    // depth = DURATION_SEC/2 = 3 (one-directional linear time ramp over the loop).
    expect(preset!.playhead.depths[0]).toBe(T / 2);
  });

  // ── (a) Byte-stable static — STOP gate ────────────────────────────────────
  describe('(a) byte-stable static vs pre-epic baseline', () => {
    for (const [w, h] of SIZES) {
      it(`${w}×${h} default params, no modulation == captured static baseline`, () => {
        const hash = render(w, h, undefined, undefined, undefined);
        expect(hash).toBe(fx.static[`${w}x${h}`]);
      });
    }
  });

  // ── (d) Static byte-stable gate ───────────────────────────────────────────
  describe('(d) static-byte-stable gate', () => {
    const disabled: Record<string, ParamModulation> = {
      playhead: {
        paramKey: 'playhead',
        enabled: false,
        sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
        depths: [T / 2],
      },
    };
    for (const [w, h] of SIZES) {
      it(`${w}×${h}: undefined === empty === disabled === static baseline`, () => {
        // With no active modulation, playhead stays 0 → sim steps 0, envelope 0
        // → pure background, regardless of frameIndex/timeSec (which generate()
        // no longer reads). Render at frameIndex 0 to also prove timeSec is
        // ignored by the generator.
        const undefMod = render(w, h, undefined, 0, undefined);
        const emptyMod = render(w, h, undefined, 0, {});
        const disabledMod = render(w, h, undefined, 0, disabled);
        expect(emptyMod).toBe(undefMod);
        expect(disabledMod).toBe(undefMod);
        expect(undefMod).toBe(fx.static[`${w}x${h}`]);
      });
    }
  });

  // ── (b) Default preset == manual injection (BYTE-EQUALITY gate) ────────────
  describe('(b) default preset reproduces sawtooth playhead ramp (byte-exact)', () => {
    const preset = pingPong.defaultModulations!;
    for (const [w, h] of SIZES) {
      for (const f of fx.driftFrameIndices) {
        it(`${w}×${h} frame ${f}: preset-resolved == manual injection`, () => {
          const timeSec = timeSecForFrame(f, FPS);
          const src = preset.playhead.sources[0];
          const depth = preset.playhead.depths[0];
          // Convention 2: playhead centers on 0, so manual = 0 + depth·evalSource.
          const manualPlayhead = depth * evalSource(src, timeSec, T);

          const manual = render(w, h, { playhead: manualPlayhead }, f, undefined);
          // playhead=0 baseParams ⇒ resolver center for playhead is 0.
          const presetResolved = render(w, h, { playhead: 0 }, f, preset);
          expect(presetResolved).toBe(manual);
        });
      }
    }

    it('the playhead ramp actually changes the render: two phases differ', () => {
      const fa = render(400, 400, { playhead: 0 }, fx.driftFrameIndices[1], preset);
      const fb = render(400, 400, { playhead: 0 }, fx.driftFrameIndices[3], preset);
      expect(fa).not.toBe(fb);
    });
  });

  // ── (c) Loop coverage + seam continuity (pgen#2067 regression) ────────────────
  //
  // The bug: the center-0 sawtooth swept playhead through [−3, +3], but
  // generate() floored negative playheads to totalSteps=0 AND zeroed the
  // envelope for playhead<=0, so the ENTIRE negative half of the loop rendered
  // pure background — a hard blank-half cut. The fix WRAPS playhead modulo
  // DURATION_SEC so the sweep covers a full seamless [0, 6) loop.
  //
  // NOTE on assertion strength: a naive "multiple non-blank frames exist" check
  // would PASS on the buggy code (its positive-playhead frames τ=5/8..7/8 were
  // already non-blank). The discriminating assertions below are:
  //   (i) at most ONE sampled frame is blank (buggy: 5 of 8 blank; fixed: 1),
  //  (ii) the EARLY-loop frame τ=1/8 is non-blank (buggy: blank; fixed: alive).
  describe('(c) default-preset loop coverage is alive across the whole loop', () => {
    const BG = SCHEME.palette[0];
    // Manual playhead = sawtooth value at fraction τ: DURATION·frac(τ) − DURATION/2.
    const playheadAt = (tau: number) => T * (tau - Math.floor(tau)) - T / 2;

    it('800×600: at most one of the 8 loop frames is blank, and τ=1/8 is alive', () => {
      const taus = [0, 1 / 8, 2 / 8, 3 / 8, 4 / 8, 5 / 8, 6 / 8, 7 / 8];
      const counts = taus.map((tau) => nonBgPixelCount(renderBuffer(800, 600, playheadAt(tau)), BG));
      // Per-frame evidence (visible in test output on failure).
      console.log('ping-pong loop non-bg pixel counts (τ=0..7/8):', counts);

      const blankCount = counts.filter((c) => c === 0).length;
      // (i) The blank-HALF bug produced 5 blank frames; the fix leaves exactly
      // one (the wrap point near τ=4/8 where wrapped ≈ DURATION ≡ 0).
      expect(blankCount).toBeLessThanOrEqual(1);

      // (ii) τ=1/8 sits in the OLD blank half (playhead −2.25). It must now be
      // non-blank — this single assertion fails hard on the buggy code.
      expect(counts[1]).toBeGreaterThan(0);
    });

    it('800×600: loop seam is continuous — last frame ≈ frame 0 (MSE small)', () => {
      // The actual last playback frame is frameIndex N−1 (N = fps·dur = 180),
      // τ = 179/180 → wrapped ≈ 2.967, just shy of the τ=0 wrapped value 3.
      // Their renders must be near-identical (small MSE) for a seamless loop.
      const N = FPS * T; // 180
      const lastTau = (N - 1) / N;
      const frameLast = renderBuffer(800, 600, playheadAt(lastTau));
      const frameZero = renderBuffer(800, 600, playheadAt(0));
      // Both are mid-loop (heavily non-blank). The seam differs only by ~2 sim
      // steps of circle drift plus a sub-1% alpha-envelope delta, whereas a
      // genuinely distinct phase (τ=2/8) differs by a different circle layout.
      // Assert the seam MSE is a small fraction of the distinct-phase MSE — this
      // is the construction-level seamlessness guarantee, robust to absolute
      // pixel-count scale.
      const seamMse = mse(frameLast, frameZero);
      const distinctMse = mse(renderBuffer(800, 600, playheadAt(2 / 8)), frameZero);
      expect(seamMse).toBeLessThan(distinctMse * 0.2);
    });
  });
});
