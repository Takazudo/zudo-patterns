/**
 * Wave 5 Batch 3 (pgen#2056) — wave-interference + wave-interference-drift unification.
 *
 * CPU-vs-CPU acceptance tests (no browser):
 *
 *   (a) Deterministic static: the unified `wave-interference` with default
 *       params and NO modulation repeats exactly at BOTH 1280×600 and 400×400.
 *       The canonical source-table parity fix intentionally supersedes the
 *       pre-epic random source geometry.
 *
 *   (b) Default-preset parity: the unified pattern rendered WITH the bundled
 *       default preset + explicit wavePhase=0 (via the §8 CPU modulation pre-pass)
 *       is byte-identical to the SAME pattern rendered with the wavePhase param
 *       injected manually as evalLFO(t). This proves the modulation engine +
 *       the sine LFO produces the same wavePhase value at the same time as
 *       manual injection.
 *
 *   (d) Static byte-stable gate: render(mod undefined) === render(mod
 *       {enabled:false}) === render(mod {}).
 *
 * NOTE: Test (b) is NOT compared against the old wave-interference-drift hashes.
 * Test (b) verifies that the LFO-resolved wavePhase == manually-injected
 * wavePhase (CPU-vs-CPU parity on the same unified source field).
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
import { waveInterference } from '../wave-interference.js';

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
  'wave-interference-unify-baseline.json',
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
  if (modulations && hasActiveModulation(waveInterference.paramDefs, modulations)) {
    const center = {
      ...getEffectiveParams(SEED, waveInterference.paramDefs ?? [], createRandom),
      ...(params ?? {}),
    };
    effective = resolveModulatedParams({
      baseParams: params,
      modulations,
      paramDefs: waveInterference.paramDefs,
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
  waveInterference.generate(ctx, opts);
  return sha256(new Uint8Array(canvas.toBuffer('raw')));
}

describe('wave-interference unification (#2056 Batch 3)', () => {
  it('exposes the 4-param list: 2 static + wavePhase (motion-offset) + freqSpread (#2462)', () => {
    const keys = (waveInterference.paramDefs ?? []).map((d) => d.key);
    expect(keys).toEqual(['sourceCount', 'frequency', 'wavePhase', 'freqSpread']);
    const wavePhaseDef = (waveInterference.paramDefs ?? []).find((d) => d.key === 'wavePhase');
    expect(wavePhaseDef?.type).toBe('slider');
    expect(wavePhaseDef?.type === 'slider' && wavePhaseDef.defaultValue).toBe(0);
    // Per pgen#2185 expose-all, these sliders are now (motion-offset).
    for (const key of ['sourceCount', 'frequency', 'freqSpread']) {
      const d = (waveInterference.paramDefs ?? []).find((p) => p.key === key);
      expect(d?.type).toBe('slider');
    }
  });

  // ── Granularity (pgen#2098, A-type relabel) ───────────────────────────────────
  it('frequency is the granularity control (A-type relabel, no flag)', () => {
    const g = (waveInterference.paramDefs ?? []).find((d) => d.key === 'frequency');
    expect(g?.type).toBe('slider');
    if (g?.type !== 'slider') throw new Error('frequency must be a slider');
    // Relabelled per the locked pgen#2095 spec row; A-type keeps its range/default
    // and stays seed-randomized → MUST NOT carry the granularity flag.
    expect(g.label).toBe('Frequency (Granularity)');
    expect(g.granularity).toBeFalsy();
  });

  it('ships a default modulation preset (wavePhase) that is active', () => {
    const preset = waveInterference.defaultModulations;
    expect(preset).toBeDefined();
    expect(hasActiveModulation(waveInterference.paramDefs, preset)).toBe(true);
    const src = preset!.wavePhase.sources[0];
    expect(src).toEqual({ kind: 'lfo', waveform: 'sine', rate: 2, phase: 0 });
    expect(preset!.wavePhase.depths[0]).toBeCloseTo(2 * Math.PI, 5);
  });

  it('carries the GPU shader module with u_wavePhase (no time math in code)', async () => {
    expect(waveInterference.gpu).toBeDefined();
    const src = (await waveInterference.gpu!.loadFragSource());
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/\/\/[^\n]*/g, ' ');
    expect(code).toContain('uniform float u_wavePhase;');
    // No internal time-based globalPhase computation.
    expect(code).not.toContain('u_timeSec');
    expect(code).not.toContain('DURATION_SEC');
    // CPU/GPU parity keeps discrete palette bands during modulation.
    expect(code).toContain('paletteRGB(colorIdx)');
    expect(code).not.toContain('mix(paletteRGB');
  });

  // ── (a) Byte-stable static ────────────────────────────────────────────────
  describe('(a) deterministic static canonical source field', () => {
    for (const [w, h] of SIZES) {
      it(`${w}×${h} default params, no modulation repeats exactly`, () => {
        const first = render(w, h, undefined, undefined, undefined);
        const second = render(w, h, undefined, undefined, undefined);
        expect(second).toBe(first);
      });
    }
  });

  // ── (d) Static byte-stable gate ───────────────────────────────────────────
  describe('(d) static-byte-stable gate', () => {
    const disabled: Record<string, ParamModulation> = {
      wavePhase: {
        paramKey: 'wavePhase',
        enabled: false,
        sources: [{ kind: 'lfo', waveform: 'sine', rate: 2, phase: 0 }],
        depths: [2 * Math.PI],
      },
    };
    for (const [w, h] of SIZES) {
      it(`${w}×${h}: undefined === empty === disabled`, () => {
        const undefMod = render(w, h, undefined, 0, undefined);
        const emptyMod = render(w, h, undefined, 0, {});
        const disabledMod = render(w, h, undefined, 0, disabled);
        expect(emptyMod).toBe(undefMod);
        expect(disabledMod).toBe(undefMod);
      });
    }
  });

  // ── (b) Default preset == manual wavePhase injection ─────────────────────
  describe('(b) default preset reproduces manual wavePhase sine injection (byte-exact)', () => {
    const preset = waveInterference.defaultModulations!;
    const RATE = 2;
    const DEPTH = 2 * Math.PI;
    for (const [w, h] of SIZES) {
      for (const f of fx.driftFrameIndices) {
        it(`${w}×${h} frame ${f}: preset-resolved == manual sine(rate=${RATE}) injection`, () => {
          const tau = (timeSecForFrame(f, FPS) / T) % 1;
          // Manual injection: wavePhase = DEPTH * sin(2π * RATE * τ), NO modulation.
          const manualWavePhase = DEPTH * Math.sin(2 * Math.PI * RATE * tau);
          const manual = render(w, h, { wavePhase: manualWavePhase }, f, undefined);
          // Preset resolution: explicit wavePhase=0 center (Convention 2) + default preset.
          const presetResolved = render(w, h, { wavePhase: 0 }, f, preset);
          expect(presetResolved).toBe(manual);
        });
      }
    }

    it('the modulation actually moves: two different frames differ', () => {
      // Use frames 5 and 20 (tau=5/120≈0.042 vs 20/120≈0.167):
      // wavePhase(5)  = 2π * sin(4π * 5/120)  = 2π * sin(π/6)  ≈ 2π * 0.5
      // wavePhase(20) = 2π * sin(4π * 20/120) = 2π * sin(2π/3) ≈ 2π * 0.866
      // Distinct values → distinct phase offsets → distinct renders.
      const f0 = render(400, 400, { wavePhase: 0 }, 5, preset);
      const f2 = render(400, 400, { wavePhase: 0 }, 20, preset);
      expect(f0).not.toBe(f2);
    });
  });
});
