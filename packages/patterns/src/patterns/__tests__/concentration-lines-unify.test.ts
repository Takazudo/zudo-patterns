/**
 * Wave 5 Batch 3 (pgen#2056) — concentration-lines + concentration-lines-pulse unification.
 *
 * CPU-vs-CPU acceptance tests (no browser):
 *
 *   (a) Byte-stable static: the unified `concentration-lines` with default params
 *       and NO modulation renders byte-identical to the captured POST-pgen#3592 static
 *       `concentration-lines` baseline, at BOTH 1280×600 and 400×400. This is now a
 *       within-build byte-stability self-snapshot, NOT a cross-code match against
 *       pre-epic output — pgen#3592 (Param Parity) made generate() seed-randomize
 *       taperRatio via getStaticParamKeys(paramDefs) (replacing the old hand-written
 *       6-key list, which also force-included centerOffsetX/Y that are now correctly
 *       excluded as motion-offset sliders), so the fixture was regenerated against
 *       the unified pattern's own current output.
 *
 *   (b) Default-preset parity: the unified pattern rendered WITH the bundled
 *       default preset + explicit pulsePhase=0 (via the §8 CPU modulation pre-pass)
 *       is byte-identical to the SAME pattern rendered with the pulsePhase param
 *       injected manually as evalLFO(t). Proves the modulation engine produces
 *       the same pulsePhase value at the same time as manual injection.
 *
 *   (d) Static byte-stable gate: render(mod undefined) === render(mod
 *       {enabled:false}) === render(mod {}) === the POST-pgen#3592 static baseline
 *       (self-snapshot, same one asserted by test (a)).
 *
 * NOTE: Test (b) is NOT compared against the old concentration-lines-pulse hashes.
 * The old pulse consumed extra rand() calls (speedInteger + per-line perLinePhase)
 * before the drawing loop; the unified pattern uses only the 6 static param rand()
 * calls + hashString for per-line phase. Different rand-consumption ⇒ different
 * line geometry. Test (b) verifies LFO parity on the same unified geometry.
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
import { concentrationLines } from '../concentration-lines.js';

// node-canvas Path2D polyfill
class StubPath2D {
  moveTo() {}
  lineTo() {}
  bezierCurveTo() {}
  quadraticCurveTo() {}
  closePath() {}
}
if (typeof (globalThis as { Path2D?: unknown }).Path2D === 'undefined') {
  (globalThis as { Path2D?: unknown }).Path2D = StubPath2D;
}

const FIXTURE_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'concentration-lines-unify-baseline.json',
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
const SIZES: [number, number][] = [[1280, 600], [400, 400]];
/** Default pulse depth value: 60% → 0.6 */
const DEFAULT_PULSE_DEPTH = 0.6;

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
  if (modulations && hasActiveModulation(concentrationLines.paramDefs, modulations)) {
    const center = {
      ...getEffectiveParams(SEED, concentrationLines.paramDefs ?? [], createRandom),
      ...(params ?? {}),
    };
    effective = resolveModulatedParams({
      baseParams: params,
      modulations,
      paramDefs: concentrationLines.paramDefs,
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
  concentrationLines.generate(ctx, opts);
  return sha256(new Uint8Array(canvas.toBuffer('raw')));
}

describe('concentration-lines unification (#2056 Batch 3)', () => {
  it('exposes the 9-param list: 6 static + pulsePhase (motion-offset) + granularity + taperRatio', () => {
    const keys = (concentrationLines.paramDefs ?? []).map((d) => d.key);
    // Granularity Refactor (pgen#2096) appended a `granularity` slider (B-type).
    // core-b (pgen#2456) appended taperRatio (advanced, hardcoded-const exposed).
    expect(keys).toEqual([
      'lineCount', 'innerRadius', 'lineWidthRange', 'jitter',
      'centerOffsetX', 'centerOffsetY', 'pulsePhase', 'granularity',
      'taperRatio',
    ]);
    const pulsePhaseDef = (concentrationLines.paramDefs ?? []).find((d) => d.key === 'pulsePhase');
    expect(pulsePhaseDef?.type).toBe('slider');
    expect(pulsePhaseDef?.type === 'slider' && pulsePhaseDef.defaultValue).toBe(0);
    // The pulseDepth slider no longer exists.
    const pulseDepthDef = (concentrationLines.paramDefs ?? []).find((d) => d.key === 'pulseDepth');
    expect(pulseDepthDef).toBeUndefined();
  });

  // ── Pattern Granularity Refactor (pgen#2096) — B-type granularity slider ───────
  it('granularity slider is B-type (M1): granularity:true, default 1, range 0.2–5, modulatable per #2185', () => {
    const def = (concentrationLines.paramDefs ?? []).find((d) => d.key === 'granularity');
    expect(def).toBeDefined();
    expect(def?.type).toBe('slider');
    if (def?.type === 'slider') {
      expect(def.granularity).toBe(true);
      expect(def.defaultValue).toBe(1);
      expect(def.min).toBe(0.2);
      expect(def.max).toBe(5);
      expect(def.step).toBe(0.05);
    }
  });

  it('granularity drives the former zoom math: GPU u_innerRadius / u_lineWidthRange divide by granularity', () => {
    const base = concentrationLines.gpu!.buildUniforms!({
      width: 400, height: 400, rand: () => 0, colorScheme: SCHEME,
      params: { granularity: 1 },
    });
    const dense = concentrationLines.gpu!.buildUniforms!({
      width: 400, height: 400, rand: () => 0, colorScheme: SCHEME,
      params: { granularity: 2 },
    });
    // innerRadius and lineWidth both divide by granularity (matches old /zoom).
    expect(dense.u_innerRadius as number).toBeCloseTo((base.u_innerRadius as number) / 2, 6);
    expect(dense.u_lineWidthRange as number).toBeCloseTo((base.u_lineWidthRange as number) / 2, 6);
    // outerRadius (canvas diagonal) is granularity-independent.
    expect(dense.u_outerRadius).toBe(base.u_outerRadius);
  });

  it('default granularity (param absent) == granularity=1 explicitly (drop-in identity)', () => {
    const implicit = concentrationLines.gpu!.buildUniforms!({
      width: 400, height: 400, rand: () => 0, colorScheme: SCHEME,
    });
    const explicit = concentrationLines.gpu!.buildUniforms!({
      width: 400, height: 400, rand: () => 0, colorScheme: SCHEME,
      params: { granularity: 1 },
    });
    expect(explicit.u_innerRadius).toBe(implicit.u_innerRadius);
    expect(explicit.u_lineWidthRange).toBe(implicit.u_lineWidthRange);
  });

  it('CPU render at seed-drawn granularity == default static baseline (byte-identical)', () => {
    // Granularity now seed-randomizes like any slider (pgen#3474): the default
    // (params absent) render draws granularity from the seed, so it is NO LONGER
    // equal to an explicit granularity=1. The genuine CPU↔viewer parity is that
    // the default render reproduces exactly when granularity is pinned to its
    // seed-drawn value (the value getEffectiveParams resolves for this seed).
    const g = getEffectiveParams(SEED, concentrationLines.paramDefs ?? [], createRandom).granularity;
    for (const [w, h] of SIZES) {
      const def = render(w, h, undefined, undefined, undefined);
      const pinned = render(w, h, { granularity: g }, undefined, undefined);
      expect(pinned).toBe(def);
      // ...and the default static render equals the captured static baseline.
      expect(def).toBe(fx.static[`${w}x${h}`]);
    }
  });

  it('CPU render changes when granularity changes (innerRadius/lineWidth differ)', () => {
    const g1 = render(400, 400, { granularity: 1 }, undefined, undefined);
    const g2 = render(400, 400, { granularity: 2 }, undefined, undefined);
    expect(g2).not.toBe(g1);
  });

  it('ships a default modulation preset (pulsePhase) that is active', () => {
    const preset = concentrationLines.defaultModulations;
    expect(preset).toBeDefined();
    expect(hasActiveModulation(concentrationLines.paramDefs, preset)).toBe(true);
    const src = preset!.pulsePhase.sources[0];
    expect(src).toEqual({ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 });
    expect(preset!.pulsePhase.depths[0]).toBeCloseTo(DEFAULT_PULSE_DEPTH, 5);
  });

  it('carries the GPU shader module with u_pulsePhase (no time math in code)', async () => {
    expect(concentrationLines.gpu).toBeDefined();
    const src = (await concentrationLines.gpu!.loadFragSource());
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/\/\/[^\n]*/g, ' ');
    expect(code).toContain('uniform float u_pulsePhase;');
    // No legacy speedInt or time-based globalPhase.
    expect(code).not.toContain('u_speedInt');
    expect(code).not.toContain('u_timeSec');
    expect(code).not.toContain('DURATION_SEC');
    expect(code).not.toContain('u_pulseDepth');
  });

  // ── (a) Byte-stable static ────────────────────────────────────────────────
  describe('(a) byte-stable static — post-#3592 self-snapshot', () => {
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
      pulsePhase: {
        paramKey: 'pulsePhase',
        enabled: false,
        sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
        depths: [DEFAULT_PULSE_DEPTH],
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

  // ── (b) Default preset == manual pulsePhase injection ─────────────────────
  describe('(b) default preset reproduces manual pulsePhase sine injection (byte-exact)', () => {
    const preset = concentrationLines.defaultModulations!;
    const RATE = 1;
    const DEPTH = DEFAULT_PULSE_DEPTH;
    const frameIndices = fx.driftFrameIndices;
    for (const [w, h] of SIZES) {
      for (const f of frameIndices) {
        it(`${w}×${h} frame ${f}: preset-resolved == manual sine(rate=${RATE}) injection`, () => {
          const tau = (timeSecForFrame(f, FPS) / T) % 1;
          const manualPulsePhase = DEPTH * Math.sin(2 * Math.PI * RATE * tau);
          const manual = render(w, h, { pulsePhase: manualPulsePhase }, f, undefined);
          const presetResolved = render(w, h, { pulsePhase: 0 }, f, preset);
          expect(presetResolved).toBe(manual);
        });
      }
    }

    it('the modulation actually moves: two different frames differ', () => {
      // Use frames 0 and 10 (tau=0 vs 10/120≈0.083):
      // pulsePhase(0)  = 0.6 * sin(2π * 0)   = 0
      // pulsePhase(10) = 0.6 * sin(2π * 0.083) ≈ 0.6 * 0.5 = 0.3
      // Distinct values → distinct pulse → distinct renders.
      const f0 = render(400, 400, { pulsePhase: 0 }, 0, preset);
      const f2 = render(400, 400, { pulsePhase: 0 }, 10, preset);
      expect(f0).not.toBe(f2);
    });
  });
});
