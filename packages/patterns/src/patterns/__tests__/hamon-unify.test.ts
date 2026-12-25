/**
 * pgen#2065 — hamon unification (single pattern, CPU Canvas2D, no .frag).
 *
 * hamon was already a single self-animating pattern (timeSec-driven expanding
 * water ripples). The unification makes generate() static at the time-domain
 * entry and adds one (motion-offset) motion param, `ripplePhase` (the animation
 * playhead in seconds). The default modulation preset (sawtooth, rate 1,
 * depth 3) sweeps ripplePhase across one DURATION_SEC=6 loop to reproduce the
 * legacy expansion.
 *
 * Because hamon ADDS a param and removes none, randomizeDefaults consumes the
 * same rand() stream as before.
 *
 * Test (a) is now a within-build byte-stability SELF-SNAPSHOT, like the twin
 * unifications it used to be contrasted against — NOT a genuine cross-code
 * match against pre-epic output. pgen#3592 (Param Parity) made generate()
 * seed-randomize speedJitter/alphaPeak/parentOpacity/childOpacity via
 * getStaticParamKeys(paramDefs) (replacing the old hand-written key list,
 * which pinned all four at their defaultValues). These four are inert
 * scalars (envelope/opacity/jitter-amplitude multipliers) that don't gate any
 * additional rand()-consuming branch, so the draw count is unchanged — only
 * the WRITTEN values differ from the old pinned defaults, hence the fixture
 * was regenerated against the unified pattern's own current output.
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
import { hamon } from '../hamon.js';

const FIXTURE_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'hamon-unify-baseline.json',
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
const T = fx.durationMs / 1000; // DURATION_SEC = 6
const SIZES: [number, number][] = [[1280, 600], [400, 400]];
const PRESET_DEPTH = T / 2; // = 3, matches hamon's defaultModulations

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
  if (modulations && hasActiveModulation(hamon.paramDefs, modulations)) {
    const center = {
      ...getEffectiveParams(SEED, hamon.paramDefs ?? [], createRandom),
      ...(params ?? {}),
    };
    effective = resolveModulatedParams({
      baseParams: params,
      modulations,
      paramDefs: hamon.paramDefs,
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
  hamon.generate(ctx, opts);
  return sha256(new Uint8Array(canvas.toBuffer('raw')));
}

describe('hamon unification (#2065)', () => {
  it('exposes the 6-param list: 4 original + ripplePhase (motion-offset) + granularity (#2101) (+ 4 advanced hidden-param sliders in Wave 2c)', () => {
    const keys = (hamon.paramDefs ?? []).map((d) => d.key);
    // Wave 2c appended 4 advanced sliders: speedJitter, alphaPeak, parentOpacity, childOpacity.
    expect(keys).toEqual(['parentCount', 'speedScale', 'lifetimeFrac', 'strokeWidth', 'ripplePhase', 'granularity', 'speedJitter', 'alphaPeak', 'parentOpacity', 'childOpacity']);
    const d = (hamon.paramDefs ?? []).find((p) => p.key === 'ripplePhase');
    expect(d?.type).toBe('slider');
    expect(d?.type).toBe('slider');
    expect(d?.type === 'slider' && (d as { defaultValue?: number }).defaultValue).toBe(0);
    // granularity: IS (motion-offset) per pgen#2185 carve-out, default 1, granularity:true flag set
    const g = (hamon.paramDefs ?? []).find((p) => p.key === 'granularity');
    expect(g?.type).toBe('slider');
    expect(g?.type === 'slider' && (g as { granularity?: boolean }).granularity).toBe(true);
    expect(g?.type === 'slider' && (g as { defaultValue?: number }).defaultValue).toBe(1);
    expect(g?.type).toBe('slider');
  });

  it('ships a default modulation preset (sawtooth ripple phase) that is active', () => {
    const preset = hamon.defaultModulations;
    expect(preset).toBeDefined();
    expect(hasActiveModulation(hamon.paramDefs, preset)).toBe(true);
    const src = preset!.ripplePhase.sources[0];
    expect(src).toEqual({ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 });
    expect(preset!.ripplePhase.depths).toEqual([PRESET_DEPTH]);
  });

  // ── (a) Byte-stable static — post-pgen#3592 self-snapshot ──────────────────────
  describe('(a) byte-stable static — post-#3592 self-snapshot', () => {
    for (const [w, h] of SIZES) {
      it(`${w}×${h} default params (ripplePhase=0), no modulation == captured static baseline`, () => {
        const hash = render(w, h, undefined, undefined, undefined);
        expect(hash).toBe(fx.static[`${w}x${h}`]);
      });
    }
  });

  // ── (d) Static byte-stable gate ───────────────────────────────────────────
  describe('(d) static-byte-stable gate', () => {
    const disabled: Record<string, ParamModulation> = {
      ripplePhase: {
        paramKey: 'ripplePhase',
        enabled: false,
        sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
        depths: [PRESET_DEPTH],
      },
    };
    for (const [w, h] of SIZES) {
      it(`${w}×${h}: undefined === empty === disabled === static baseline`, () => {
        const undefMod = render(w, h, undefined, 0, undefined);
        const emptyMod = render(w, h, undefined, 0, {});
        const disabledMod = render(w, h, undefined, 0, disabled);
        expect(emptyMod).toBe(undefMod);
        expect(disabledMod).toBe(undefMod);
        expect(undefMod).toBe(fx.static[`${w}x${h}`]);
      });
    }
  });

  // ── (b) Preset == manual ripplePhase injection (byte-exact CPU-vs-CPU) ─────
  describe('(b) default preset reproduces sawtooth ripple phase (byte-exact CPU-vs-CPU)', () => {
    const preset = hamon.defaultModulations!;
    // Sawtooth LFO: s(τ) = 2·frac(rate·τ + phase) − 1, rate=1, phase=0.
    // depth · s(τ) gives the ripplePhase (playhead, seconds) at each time.
    function sawtoothPhase(f: number): number {
      const tau = (timeSecForFrame(f, FPS) / T) % 1;
      const s = 2 * ((1 * tau + 0) % 1) - 1;
      return PRESET_DEPTH * s;
    }
    for (const [w, h] of SIZES) {
      for (const f of fx.driftFrameIndices) {
        it(`${w}×${h} frame ${f}: preset-resolved == manual ripplePhase injection`, () => {
          const phase = sawtoothPhase(f);
          const manual = render(w, h, { ripplePhase: phase }, f, undefined);
          const presetResolved = render(w, h, { ripplePhase: 0 }, f, preset);
          expect(presetResolved).toBe(manual);
        });
      }
    }

    it('ripplePhase actually changes the output at a mid-animation phase', () => {
      const atZero = render(400, 400, { ripplePhase: 0 }, 0, undefined);
      const atPhase = render(400, 400, { ripplePhase: 2.5 }, 0, undefined);
      expect(atZero).not.toBe(atPhase);
    });
  });
});
