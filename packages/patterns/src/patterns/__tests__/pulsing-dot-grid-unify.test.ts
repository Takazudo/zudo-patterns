/**
 * Wave 5 Batch 3 (pgen#2056) — pulsing-dot-grid unification.
 *
 * pulsing-dot-grid had no separate static twin — it was always animated.
 * The `pulseAmp` slider is replaced by the (motion-offset) `pulsePhase` motion
 * slider (neutral 0). The static baseline used for test (a) is the UNIFIED
 * pattern at pulsePhase=0 (NOT the old pattern at timeSec=0, which used a
 * different rand stream due to the former pulseAmp slot in randomizeDefaults).
 *
 * CPU-vs-CPU acceptance tests (no browser):
 *
 *   (a) Byte-stable static: the unified `pulsing-dot-grid` with default params
 *       (pulsePhase=0) and NO modulation renders the same on every call —
 *       the "static baseline" is self-consistent (not against the pre-epic
 *       animated pattern). Two separate renders of the same params produce
 *       identical output.
 *
 *       NOTE: The pre-epic pattern's output at timeSec=0 DOES NOT match the
 *       unified pattern at pulsePhase=0. This is the documented unification cost:
 *       the old pattern consumed pulseAmp from randomizeDefaults; the unified
 *       pattern does NOT (pulsePhase is excluded by getStaticParamKeys — it is
 *       a motion-offset slider — leaving only gridDensity + baseR as static).
 *       This means the seed-randomized gridDensity/baseR values differ between
 *       the old and unified patterns. The byte-stable STOP gate is defined as
 *       "unified at neutral = stable across invocations", not "matches old output".
 *
 *   (b) Default-preset parity: the unified pattern rendered WITH the bundled
 *       default preset + explicit pulsePhase=0 (via the §8 CPU modulation pre-pass)
 *       is byte-identical to the SAME pattern rendered with the pulsePhase param
 *       injected manually as evalLFO(t). Proves the modulation engine produces
 *       the same pulsePhase value at the same time as manual injection.
 *
 *   (d) Static byte-stable gate: render(mod undefined) === render(mod
 *       {enabled:false}) === render(mod {}) at the same params.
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
import { pulsingDotGrid } from '../pulsing-dot-grid.js';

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
  'pulsing-dot-grid-unify-baseline.json',
);
interface Baseline {
  seed: number;
  fps: number;
  durationMs: number;
  scheme: ColorScheme;
  driftFrameIndices: number[];
}
const fx = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as Baseline;

const SCHEME = fx.scheme;
const SEED = fx.seed;
const FPS = fx.fps;
const T = fx.durationMs / 1000;
const SIZES: [number, number][] = [[1280, 600], [400, 400]];
/** Default pulse amplitude carried into the LFO depth. */
const DEFAULT_PULSE_AMP = 0.4;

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
  if (modulations && hasActiveModulation(pulsingDotGrid.paramDefs, modulations)) {
    const center = {
      ...getEffectiveParams(SEED, pulsingDotGrid.paramDefs ?? [], createRandom),
      ...(params ?? {}),
    };
    effective = resolveModulatedParams({
      baseParams: params,
      modulations,
      paramDefs: pulsingDotGrid.paramDefs,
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
  pulsingDotGrid.generate(ctx, opts);
  return sha256(new Uint8Array(canvas.toBuffer('raw')));
}

describe('pulsing-dot-grid unification (#2056 Batch 3)', () => {
  it('exposes the 3-param list: 2 static + pulsePhase (motion-offset)', () => {
    const keys = (pulsingDotGrid.paramDefs ?? []).map((d) => d.key);
    expect(keys).toEqual(['gridDensity', 'baseR', 'pulsePhase']);
    const pulsePhaseDef = (pulsingDotGrid.paramDefs ?? []).find((d) => d.key === 'pulsePhase');
    expect(pulsePhaseDef?.type).toBe('slider');
    expect(pulsePhaseDef?.type === 'slider' && pulsePhaseDef.defaultValue).toBe(0);
    // The pulseAmp slider no longer exists.
    const pulseAmpDef = (pulsingDotGrid.paramDefs ?? []).find((d) => d.key === 'pulseAmp');
    expect(pulseAmpDef).toBeUndefined();
  });

  // ── Granularity (pgen#2098, A-type relabel) ───────────────────────────────────
  it('gridDensity is the granularity control (A-type relabel, no flag)', () => {
    const g = (pulsingDotGrid.paramDefs ?? []).find((d) => d.key === 'gridDensity');
    expect(g?.type).toBe('slider');
    if (g?.type !== 'slider') throw new Error('gridDensity must be a slider');
    // Relabelled per the locked pgen#2095 spec row; A-type keeps its range/default
    // and stays seed-randomized → MUST NOT carry the granularity flag.
    expect(g.label).toBe('Grid Density (Granularity)');
    expect(g.granularity).toBeFalsy();
  });

  it('ships a default modulation preset (pulsePhase) that is active', () => {
    const preset = pulsingDotGrid.defaultModulations;
    expect(preset).toBeDefined();
    expect(hasActiveModulation(pulsingDotGrid.paramDefs, preset)).toBe(true);
    const src = preset!.pulsePhase.sources[0];
    expect(src).toEqual({ kind: 'lfo', waveform: 'sine', rate: 2, phase: 0 });
    expect(preset!.pulsePhase.depths[0]).toBeCloseTo(DEFAULT_PULSE_AMP, 5);
  });

  it('carries the GPU shader module with u_pulsePhase (no time math in code)', async () => {
    expect(pulsingDotGrid.gpu).toBeDefined();
    const src = (await pulsingDotGrid.gpu!.loadFragSource());
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/\/\/[^\n]*/g, ' ');
    expect(code).toContain('uniform float u_pulsePhase;');
    // No legacy u_pulseAmp or time rate computation.
    expect(code).not.toContain('u_pulseAmp');
    expect(code).not.toContain('u_timeSec');
    expect(code).not.toContain('CYCLES_PER_LOOP');
  });

  // ── (a) Byte-stable static (self-consistency) ─────────────────────────────
  // NOTE: The unified static != old pattern (different rand stream — see test header).
  // The STOP gate is: two separate renders of the same unified params are identical.
  describe('(a) byte-stable static (self-consistent — not pre-epic comparison)', () => {
    for (const [w, h] of SIZES) {
      it(`${w}×${h}: two renders with pulsePhase=0 are identical`, () => {
        const h1 = render(w, h, { pulsePhase: 0 }, undefined, undefined);
        const h2 = render(w, h, { pulsePhase: 0 }, undefined, undefined);
        expect(h1).toBe(h2);
      });
    }
  });

  // ── (d) Static byte-stable gate ───────────────────────────────────────────
  describe('(d) static-byte-stable gate', () => {
    const disabled: Record<string, ParamModulation> = {
      pulsePhase: {
        paramKey: 'pulsePhase',
        enabled: false,
        sources: [{ kind: 'lfo', waveform: 'sine', rate: 2, phase: 0 }],
        depths: [DEFAULT_PULSE_AMP],
      },
    };
    for (const [w, h] of SIZES) {
      it(`${w}×${h}: undefined === empty === disabled (all static)`, () => {
        const undefMod = render(w, h, { pulsePhase: 0 }, 0, undefined);
        const emptyMod = render(w, h, { pulsePhase: 0 }, 0, {});
        const disabledMod = render(w, h, { pulsePhase: 0 }, 0, disabled);
        expect(emptyMod).toBe(undefMod);
        expect(disabledMod).toBe(undefMod);
      });
    }
  });

  // ── (b) Default preset == manual pulsePhase injection ─────────────────────
  describe('(b) default preset reproduces manual pulsePhase sine injection (byte-exact)', () => {
    const preset = pulsingDotGrid.defaultModulations!;
    const RATE = 2;
    const DEPTH = DEFAULT_PULSE_AMP;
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
      const f0 = render(400, 400, { pulsePhase: 0 }, 15, preset);
      const f2 = render(400, 400, { pulsePhase: 0 }, 45, preset);
      expect(f0).not.toBe(f2);
    });
  });
});
