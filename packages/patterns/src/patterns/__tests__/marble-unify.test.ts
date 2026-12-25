/**
 * Wave 5 batch 1 (pgen#2054) — marble + marble-drift unification.
 *
 * CPU-vs-CPU acceptance tests (no browser).
 * See topographic-unify.test.ts for the test contract description.
 *
 * Test (a) is now a within-build byte-stability SELF-SNAPSHOT, not a
 * cross-code match against pre-epic output. pgen#3592 (Param Parity) made
 * generate() seed-randomize veinGamma/turb2Weight via
 * getStaticParamKeys(paramDefs) (replacing the old hand-written key list,
 * which pinned both at their defaultValues). Both are inert scalars (a
 * pow() gamma exponent and a turbulence-layer-2 weight multiplier) that
 * don't gate any additional rand()-consuming branch, so the draw count is
 * unchanged — only the WRITTEN values differ, hence the fixture was
 * regenerated against the unified pattern's own current output.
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
import { marble } from '../marble.js';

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
  'marble-unify-baseline.json',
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
const DEPTH = 0.8; // legacy timeRadius default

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
  if (modulations && hasActiveModulation(marble.paramDefs, modulations)) {
    const center = {
      ...getEffectiveParams(SEED, marble.paramDefs ?? [], createRandom),
      ...(params ?? {}),
    };
    effective = resolveModulatedParams({
      baseParams: params,
      modulations,
      paramDefs: marble.paramDefs,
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
  marble.generate(ctx, opts);
  return sha256(new Uint8Array(canvas.toBuffer('raw')));
}

describe('marble unification (#2054 batch 1)', () => {
  it('exposes the 5-param list: 3 static + turbOffsetX/Y (motion-offset)', () => {
    const keys = (marble.paramDefs ?? []).map((d) => d.key);
    // pgen#2459: veinGamma and turb2Weight added as advanced hidden-param sliders.
    expect(keys).toEqual(['noiseScale', 'veinFrequency', 'turbulenceAmplitude', 'turbOffsetX', 'turbOffsetY', 'veinGamma', 'turb2Weight']);
    for (const key of ['turbOffsetX', 'turbOffsetY']) {
      const d = (marble.paramDefs ?? []).find((p) => p.key === key);
      expect(d?.type).toBe('slider');
      expect(d?.type).toBe('slider');
      expect(d?.type === 'slider' && (d as { defaultValue?: number }).defaultValue).toBe(0);
    }
  });

  it('ships a default modulation preset (drift) that is an active modulation', () => {
    const preset = marble.defaultModulations;
    expect(preset).toBeDefined();
    expect(hasActiveModulation(marble.paramDefs, preset)).toBe(true);
    const x = preset!.turbOffsetX.sources[0];
    const y = preset!.turbOffsetY.sources[0];
    expect(x).toEqual({ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0.25 });
    expect(y).toEqual({ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 });
    expect(preset!.turbOffsetX.depths).toEqual([DEPTH]);
    expect(preset!.turbOffsetY.depths).toEqual([DEPTH]);
  });

  it('carries the GPU shader module with offset uniforms (no time math)', async () => {
    expect(marble.gpu).toBeDefined();
    const src = (await marble.gpu!.loadFragSource());
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/\/\/[^\n]*/g, ' ');
    expect(code).toContain('uniform float u_turbOffsetX;');
    expect(code).toContain('uniform float u_turbOffsetY;');
    expect(code).not.toContain('u_timeRadius');
    expect(code).not.toContain('u_timeSec');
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
      turbOffsetX: {
        paramKey: 'turbOffsetX',
        enabled: false,
        sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0.25 }],
        depths: [DEPTH],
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

  // ── (b) Default preset == manual circularTimeOffset injection ─────────────
  describe('(b) default preset reproduces circularTimeOffset drift (byte-exact)', () => {
    const preset = marble.defaultModulations!;
    for (const [w, h] of SIZES) {
      for (const f of fx.driftFrameIndices) {
        it(`${w}×${h} frame ${f}: preset-resolved == manual cos/sin injection`, () => {
          const tau = (timeSecForFrame(f, FPS) / T) % 1;
          const manual = render(
            w,
            h,
            {
              turbOffsetX: Math.cos(2 * Math.PI * tau) * DEPTH,
              turbOffsetY: Math.sin(2 * Math.PI * tau) * DEPTH,
            },
            f,
            undefined,
          );
          const presetResolved = render(w, h, { turbOffsetX: 0, turbOffsetY: 0 }, f, preset);
          expect(presetResolved).toBe(manual);
        });
      }
    }

    it('the drift actually moves: two phases differ', () => {
      const f0 = render(400, 400, { turbOffsetX: 0, turbOffsetY: 0 }, fx.driftFrameIndices[1], preset);
      const f2 = render(400, 400, { turbOffsetX: 0, turbOffsetY: 0 }, fx.driftFrameIndices[3], preset);
      expect(f0).not.toBe(f2);
    });
  });

  // ── Pattern Granularity Refactor (pgen#2097, marble = A-type, note †) ──────────
  // marble repurposes its EXISTING seed-randomized `noiseScale` slider as the
  // granularity control. zoom formerly multiplied BOTH noiseScale and
  // veinFrequency (note †); both `* zoom` factors were dropped. At the old
  // zoom=1 default this is a pure no-op (×1), so the default render is
  // byte-identical to the captured baseline → marble correctly stays A-type.
  // The slider stays seed-randomized so it MUST NOT carry the granularity flag.
  describe('granularity (#2097 — A-type relabel of noiseScale, note †)', () => {
    it('noiseScale is relabelled to the granularity control and is NOT flagged', () => {
      const def = (marble.paramDefs ?? []).find((p) => p.key === 'noiseScale');
      expect(def?.type).toBe('slider');
      expect(def?.label).toContain('Granularity');
      // A-type sliders stay seed-randomized → MUST NOT carry the granularity flag.
      expect(def?.type === 'slider' && (def as { granularity?: boolean }).granularity).toBeFalsy();
      // Range/default are the pre-existing slider's values (NOT rescaled to 0.2–5).
      expect(def?.type === 'slider' && def.defaultValue).toBe(0.005);
    });

    for (const [w, h] of SIZES) {
      it(`${w}×${h}: default params == captured zoom=1 static baseline (no-op at zoom=1)`, () => {
        const hash = render(w, h, undefined, undefined, undefined);
        expect(hash).toBe(fx.static[`${w}x${h}`]);
      });
    }

    it('the noiseScale (granularity) slider changes the rendered output', () => {
      const atDefault = render(400, 400, { noiseScale: 0.005 }, undefined, undefined);
      const finer = render(400, 400, { noiseScale: 0.012 }, undefined, undefined);
      expect(finer).not.toBe(atDefault);
    });
  });
});
