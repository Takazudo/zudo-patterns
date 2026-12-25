/**
 * Wave 5 batch 2 (pgen#2055) — flow-particles param-modulation unification.
 *
 * flow-particles has no separate drift twin. This test covers:
 *
 *   (a) Byte-stable static: unified `flow-particles` with orbitPhase=0 renders
 *       byte-identical to the captured baseline (old flow-particles at timeSec=0).
 *
 *   (b) Preset parity: preset-resolved == manual injection (both CPU, byte-exact).
 *       The LFO sawtooth drives orbitPhase; manual injection sets orbitPhase
 *       directly to the LFO output value. These must be identical.
 *
 *   (d) Static gate: orbitPhase=0 with no modulation == baseline.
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
import { flowParticles } from '../flow-particles.js';

const FIXTURE_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'flow-particles-unify-baseline.json',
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
  if (modulations && hasActiveModulation(flowParticles.paramDefs, modulations)) {
    const center = {
      ...getEffectiveParams(SEED, flowParticles.paramDefs ?? [], createRandom),
      ...(params ?? {}),
    };
    effective = resolveModulatedParams({
      baseParams: params,
      modulations,
      paramDefs: flowParticles.paramDefs,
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
  flowParticles.generate!(ctx, opts);
  return sha256(new Uint8Array(canvas.toBuffer('raw')));
}

describe('flow-particles unification (#2055 batch 2)', () => {
  it('exposes the 7-param list: 3 static + orbitPhase (motion-offset) + granularity + jitterSpread + maxCycles', () => {
    const keys = (flowParticles.paramDefs ?? []).map((d) => d.key);
    // Granularity Refactor (pgen#2096) appended a `granularity` slider (B-type).
    // core-b (pgen#2456) appended jitterSpread and maxCycles (advanced, hardcoded-const exposed).
    expect(keys).toEqual(['gridDim', 'baseRadius', 'orbitRadius', 'orbitPhase', 'granularity', 'jitterSpread', 'maxCycles']);
    const opDef = (flowParticles.paramDefs ?? []).find((p) => p.key === 'orbitPhase');
    expect(opDef?.type).toBe('slider');
    expect(opDef?.type === 'slider' && opDef.defaultValue).toBe(0);
  });

  it('ships an active default modulation preset for orbitPhase', () => {
    const preset = flowParticles.defaultModulations;
    expect(preset).toBeDefined();
    expect(hasActiveModulation(flowParticles.paramDefs, preset)).toBe(true);
    const src = preset!.orbitPhase.sources[0];
    expect(src).toMatchObject({ kind: 'lfo', waveform: 'sawtooth', rate: 1 });
    expect(preset!.orbitPhase.depths[0]).toBeCloseTo(2 * Math.PI, 5);
  });

  it('carries the GPU shader module with u_orbitPhase (no timeSec math)', async () => {
    expect(flowParticles.gpu).toBeDefined();
    const src = (await flowParticles.gpu!.loadFragSource());
    const code = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
    expect(code).toContain('uniform float u_orbitPhase;');
    expect(code).not.toContain('DURATION_SEC');
    expect(code).not.toContain('u_timeSec');
  });

  // ── (a) Byte-stable static ────────────────────────────────────────────────
  // At orbitPhase=0: phase = 0*cycles + initialPhase = initialPhase.
  // Same as old flow-particles at timeSec=0: phase = 0 + initialPhase = initialPhase. ✓
  describe('(a) byte-stable static vs pre-epic baseline (orbitPhase=0)', () => {
    for (const [w, h] of SIZES) {
      it(`${w}×${h} orbitPhase=0, no modulation == captured baseline`, () => {
        const hash = render(w, h, { orbitPhase: 0 }, undefined, undefined);
        expect(hash).toBe(fx.static[`${w}x${h}`]);
      });
    }
  });

  // ── (d) Static gate ───────────────────────────────────────────────────────
  describe('(d) static gate: orbitPhase=0 matches baseline', () => {
    const disabled: Record<string, ParamModulation> = {
      orbitPhase: {
        paramKey: 'orbitPhase',
        enabled: false,
        sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
        depths: [2 * Math.PI],
      },
    };
    for (const [w, h] of SIZES) {
      it(`${w}×${h}: disabled mod === orbitPhase=0 baseline`, () => {
        const baseline = render(w, h, { orbitPhase: 0 }, undefined, undefined);
        const disabledMod = render(w, h, { orbitPhase: 0 }, 0, disabled);
        expect(disabledMod).toBe(baseline);
        expect(baseline).toBe(fx.static[`${w}x${h}`]);
      });
    }
  });

  // ── (b) Preset == manual injection ────────────────────────────────────────
  describe('(b) default preset == manual orbitPhase injection (byte-exact)', () => {
    const preset = flowParticles.defaultModulations!;
    for (const [w, h] of SIZES) {
      for (const f of fx.driftFrameIndices) {
        it(`${w}×${h} frame ${f}: preset-resolved == manual injection`, () => {
          const timeSec = timeSecForFrame(f, FPS);
          const src = preset.orbitPhase.sources[0];
          const depth = preset.orbitPhase.depths[0];
          const manualOrbitPhase = depth * evalSource(src, timeSec, T);

          const manual = render(w, h, { orbitPhase: manualOrbitPhase }, f, undefined);
          const presetResolved = render(w, h, { orbitPhase: 0 }, f, preset);
          expect(presetResolved).toBe(manual);
        });
      }
    }

    it('orbit actually moves: frame 1 differs from frame 15', () => {
      // Use frames 1 and 15 which give different orbitPhase values.
      const f1 = render(400, 400, { orbitPhase: 0 }, 1, preset);
      const f15 = render(400, 400, { orbitPhase: 0 }, 15, preset);
      expect(f1).not.toBe(f15);
    });
  });
});
