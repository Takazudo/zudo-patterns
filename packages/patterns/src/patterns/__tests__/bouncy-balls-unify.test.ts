/**
 * Param Modulation unification (pgen#2066) — bouncy-balls.
 *
 * bouncy-balls is a SINGLE pattern (no static/drift twin): its motion is a
 * deterministic physics re-simulation from t=0. Following the Wave 4 recipe
 * step 6 and the already-unified hamon/noren (pgen#2065), unification makes
 * generate() STATIC at the time-domain entry by introducing one motion-offset
 * param — `simPhase` (the animation playhead in seconds) — that
 * REPLACES every read of `options.timeSec` (the sim-step count AND the
 * cross-fade seam math). The default modulation preset (sawtooth, rate 1,
 * depth = DURATION_SEC/2) sweeps simPhase across one loop to reproduce the
 * legacy constant-time advance. The physics sliders gravity/restitution/
 * holeIntervalSec REMAIN STATIC (absolute physical quantities, not a motion
 * carrier).
 *
 * Because the unification ADDS one param and removes none, randomizeDefaults
 * still consumes the same rand() stream regardless of which keys land in the
 * result (it draws once per slider in paramDefs order no matter the key list,
 * pgen#3592) — so `simSeed = options.rand()` lands on the same PRNG cursor
 * position as the pre-epic pattern, and test (a) is a GENUINE cross-code
 * match against the pre-epic static (timeSec=0 / simPhase=0) output. (The
 * previously-suppressed `holeWidthFrac`/`floorDamping` now also seed-randomize
 * under `getStaticParamKeys`, but neither is read when `simPhase=0` — the sim
 * runs zero steps — so this specific byte-match is unaffected.)
 *
 * Tests:
 *   (a) Byte-stable static — unified pattern with default params (simPhase=0)
 *       + no modulation == captured pre-epic static baseline. HARD STOP gate.
 *   (d) Static gate — undefined === {} === disabled-mod === static baseline.
 *   (b) Preset == manual simPhase injection (CPU-vs-CPU, BYTE-EXACT). The
 *       playhead flows through `evaluateParamAtTime` → clamp → `getParam`
 *       clamp in BOTH paths (preset-resolved and manual), producing a
 *       bit-identical scalar simPhase per frame; the sim re-simulates
 *       deterministically from that scalar, so the rendered bytes are
 *       identical. (B-3 gate decision: BYTE-EXACT — getParam only clamps a
 *       slider, the same op the resolver already applied, so no transform can
 *       diverge between the two paths.)
 *
 * CPU-vs-CPU only; no browser.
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
  timeSecForFrame,
  type ColorScheme,
  type ParamModulation,
  type PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { bouncyBalls } from '../bouncy-balls.js';

const FIXTURE_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'bouncy-balls-unify-baseline.json',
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
const T = fx.durationMs / 1000; // DURATION_SEC = 4
const SIZES: [number, number][] = [
  [1280, 600],
  [400, 400],
];
const PRESET_DEPTH = T / 2; // = 2, matches bouncy-balls' defaultModulations

function sha256(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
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
  if (modulations && hasActiveModulation(bouncyBalls.paramDefs, modulations)) {
    const center = {
      ...getEffectiveParams(SEED, bouncyBalls.paramDefs ?? [], createRandom),
      ...(params ?? {}),
    };
    effective = resolveModulatedParams({
      baseParams: params,
      modulations,
      paramDefs: bouncyBalls.paramDefs,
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
  bouncyBalls.generate!(ctx, opts);
  return sha256(new Uint8Array(canvas.toBuffer('raw')));
}

describe('bouncy-balls unification (#2066)', () => {
  it('exposes the 9-param list: 5 original static + granularity + simPhase + 2 exposed hidden (#2455)', () => {
    const keys = (bouncyBalls.paramDefs ?? []).map((d) => d.key);
    expect(keys).toEqual([
      'ballCount',
      'ballRadius',
      'gravity',
      'restitution',
      'holeIntervalSec',
      'granularity',
      'simPhase',
      'holeWidthFrac',
      'floorDamping',
    ]);
    // All original physics sliders are regular sliders.
    for (const key of ['ballCount', 'ballRadius', 'gravity', 'restitution', 'holeIntervalSec']) {
      const d = (bouncyBalls.paramDefs ?? []).find((p) => p.key === key);
      expect(d?.type).toBe('slider');
    }
    // granularity slider: B-geo M1, default 1.
    const gran = (bouncyBalls.paramDefs ?? []).find((p) => p.key === 'granularity');
    expect(gran?.type).toBe('slider');
    expect(gran?.type === 'slider' && (gran as { granularity?: boolean }).granularity).toBe(true);
    expect(gran?.type === 'slider' && (gran as { defaultValue?: number }).defaultValue).toBe(1);
    // simPhase is the motion playhead; default (center) 0.
    const sp = (bouncyBalls.paramDefs ?? []).find((p) => p.key === 'simPhase');
    expect(sp?.type).toBe('slider');
    expect(sp?.type === 'slider' && (sp as { defaultValue?: number }).defaultValue).toBe(0);
  });

  it('ships a default modulation preset (sawtooth sim phase) that is active', () => {
    const preset = bouncyBalls.defaultModulations;
    expect(preset).toBeDefined();
    expect(hasActiveModulation(bouncyBalls.paramDefs, preset)).toBe(true);
    const m = preset!.simPhase;
    expect(m.paramKey).toBe('simPhase');
    expect(m.enabled).toBe(true);
    // Sawtooth, rate 1, phase 0 = linear playhead sweep over one loop.
    expect(m.sources[0]).toEqual({ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 });
    expect(m.depths).toEqual([PRESET_DEPTH]);
  });

  // ── (a) Byte-stable static ──────────────────────────────────────────────
  // At simPhase=0 (default, no modulation) the sim runs ZERO steps, so the
  // frame depends only on ballCount/ballRadius/simSeed. Convention 1 keeps
  // simSeed on the identical PRNG value as the pre-epic pattern, so this is a
  // genuine cross-code match against the captured pre-epic static baseline.
  describe('(a) byte-stable static vs pre-epic baseline', () => {
    for (const [w, h] of SIZES) {
      it(`${w}×${h} default params (simPhase=0), no modulation, no time == captured static baseline`, () => {
        const hash = render(w, h, undefined, undefined, undefined);
        expect(hash).toBe(fx.static[`${w}x${h}`]);
      });
    }
  });

  // ── (d) Static gate ─────────────────────────────────────────────────────
  describe('(d) static gate: undefined === {} === disabled === baseline', () => {
    const disabled: Record<string, ParamModulation> = {
      simPhase: {
        paramKey: 'simPhase',
        enabled: false,
        sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
        depths: [PRESET_DEPTH],
      },
    };
    for (const [w, h] of SIZES) {
      it(`${w}×${h}: undefined === empty === disabled === static baseline`, () => {
        const undefMod = render(w, h, undefined, undefined, undefined);
        const emptyMod = render(w, h, undefined, undefined, {});
        const disabledMod = render(w, h, undefined, undefined, disabled);
        expect(emptyMod).toBe(undefMod);
        expect(disabledMod).toBe(undefMod);
        expect(undefMod).toBe(fx.static[`${w}x${h}`]);
      });
    }
  });

  // ── (b) Preset == manual injection (BYTE-EXACT) ─────────────────────────
  // GATE DECISION (B-3): byte-exact. getParam clamps a slider — the same op the
  // resolver already applied — so the resolved simPhase scalar is bit-identical
  // in both paths, and the deterministic re-sim from cycleT yields identical
  // bytes.
  describe('(b) default preset == manual simPhase injection (byte-exact)', () => {
    const preset = bouncyBalls.defaultModulations!;
    // Sawtooth LFO: s(τ) = 2·frac(rate·τ + phase) − 1, rate=1, phase=0.
    // depth · s(τ) gives the simPhase (playhead, seconds) at each time.
    function sawtoothPhase(f: number): number {
      const tau = (timeSecForFrame(f, FPS) / T) % 1;
      const s = 2 * ((1 * tau + 0) % 1) - 1;
      return PRESET_DEPTH * s;
    }
    for (const [w, h] of SIZES) {
      for (const f of fx.driftFrameIndices) {
        it(`${w}×${h} frame ${f}: preset-resolved == manual simPhase injection`, () => {
          const phase = sawtoothPhase(f);
          const manual = render(w, h, { simPhase: phase }, f, undefined);
          const presetResolved = render(w, h, { simPhase: 0 }, f, preset);
          expect(presetResolved).toBe(manual);
        });
      }
    }

    it('the motion actually animates: two phases differ', () => {
      // Distinct non-zero, non-equivalent playhead values produce distinct sims.
      const fa = render(400, 400, { simPhase: 1.0 }, 0, undefined);
      const fb = render(400, 400, { simPhase: 3.0 }, 0, undefined);
      expect(fa).not.toBe(fb);
    });
  });

  // ── seam preservation ───────────────────────────────────────────────────
  // The cross-fade seam: simPhase wraps mod DURATION_SEC, so simPhase=0 and
  // simPhase=T both give cycleT=0 → identical frame. Under the default preset
  // the sawtooth sweeps simPhase through [-T/2, T/2]; frame 0 (simPhase=-T/2)
  // and frame N (simPhase wrapping back) keep the loop seamless.
  it('preserves the cross-fade loop seam: frame 0 === frame N (one full loop)', () => {
    const preset = bouncyBalls.defaultModulations!;
    const frameN = Math.round(T * FPS); // sawtooth wraps simPhase back to frame-0 value
    for (const [w, h] of SIZES) {
      const f0 = render(w, h, { simPhase: 0 }, 0, preset);
      const fLoop = render(w, h, { simPhase: 0 }, frameN, preset);
      expect(fLoop).toBe(f0);
    }
  });
});
