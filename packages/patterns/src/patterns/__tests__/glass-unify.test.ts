/**
 * Wave 5 batch 1 (pgen#2054) — glass + glass-drift unification.
 *
 * CPU-vs-CPU acceptance tests (no browser).
 *
 * Glass is special: the unified pattern adds caustic sliders to the static
 * glass algorithm. When causticAmount=0, the output is byte-identical to the
 * old static glass. Test (b) asserts that manual noiseOffset injection ==
 * preset-resolved modulation, when causticAmount is set to the old drift
 * default (18).
 *
 * Test (a) is now a within-build byte-stability SELF-SNAPSHOT, not a
 * cross-code match against pre-epic output. pgen#3592 (Param Parity) made
 * generate() seed-randomize causticScale/causticAmount/frostAmount/
 * shapeSizeFrac/blurSpread via getStaticParamKeys(paramDefs) (replacing the
 * old hand-written key list, which pinned all five at their defaultValues).
 * With causticAmount now resolving non-zero for this fixture's seed,
 * generate() also calls createNoise2D(rand) — a 255-draw Fisher-Yates
 * shuffle that the old pinned causticAmount=0 skipped entirely — so the
 * downstream frosted-noise rand() stream shifts too, not just the caustic
 * math. The fixture was regenerated against the unified pattern's own
 * current output (see keysetParityNote in the fixture JSON).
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
import { glass } from '../glass.js';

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
  'glass-unify-baseline.json',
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
const DEPTH = 1.2; // legacy timeRadius default
const CAUSTIC_AMOUNT = 18; // legacy glass-drift default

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
  if (modulations && hasActiveModulation(glass.paramDefs, modulations)) {
    const center = {
      ...getEffectiveParams(SEED, glass.paramDefs ?? [], createRandom),
      ...(params ?? {}),
    };
    effective = resolveModulatedParams({
      baseParams: params,
      modulations,
      paramDefs: glass.paramDefs,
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
  glass.generate(ctx, opts);
  return sha256(new Uint8Array(canvas.toBuffer('raw')));
}

describe('glass unification (#2054 batch 1)', () => {
  it('exposes the 8-param list: 3 static + 2 caustic + noiseOffsetX/Y (motion-offset) + granularity (+ 3 advanced hidden-param sliders in Wave 2c)', () => {
    const keys = (glass.paramDefs ?? []).map((d) => d.key);
    // Wave 2c appended 3 advanced sliders: frostAmount, shapeSizeFrac, blurSpread.
    expect(keys).toEqual(['shapeCount', 'opacity', 'blurLayers', 'causticScale', 'causticAmount', 'noiseOffsetX', 'noiseOffsetY', 'granularity', 'frostAmount', 'shapeSizeFrac', 'blurSpread']);
    for (const key of ['noiseOffsetX', 'noiseOffsetY']) {
      const d = (glass.paramDefs ?? []).find((p) => p.key === key);
      expect(d?.type).toBe('slider');
      expect(d?.type).toBe('slider');
      expect(d?.type === 'slider' && (d as { defaultValue?: number }).defaultValue).toBe(0);
    }
    // causticAmount defaults to 0 (static = no caustic)
    const causticDef = (glass.paramDefs ?? []).find((p) => p.key === 'causticAmount');
    expect(causticDef?.type === 'slider' && (causticDef as { defaultValue?: number }).defaultValue).toBe(0);
  });

  // ── Pattern Granularity Refactor (pgen#2096) — B-type granularity slider ───────
  it('granularity slider is B-type (M1): granularity:true, default 1, range 0.2–5, modulatable per #2185', () => {
    const def = (glass.paramDefs ?? []).find((d) => d.key === 'granularity');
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

  it('granularity drives the former zoom math: GPU u_causticScale *granularity, u_baseSize /granularity', () => {
    const base = glass.gpu!.buildUniforms!({
      width: 400, height: 400, rand: () => 0, colorScheme: SCHEME,
      params: { granularity: 1 },
    });
    const dense = glass.gpu!.buildUniforms!({
      width: 400, height: 400, rand: () => 0, colorScheme: SCHEME,
      params: { granularity: 2 },
    });
    expect(dense.u_causticScale as number).toBeCloseTo((base.u_causticScale as number) * 2, 9);
    expect(dense.u_baseSize as number).toBeCloseTo((base.u_baseSize as number) / 2, 6);
  });

  it('default granularity (param absent) == granularity=1 explicitly (drop-in identity)', () => {
    const implicit = glass.gpu!.buildUniforms!({
      width: 400, height: 400, rand: () => 0, colorScheme: SCHEME,
    });
    const explicit = glass.gpu!.buildUniforms!({
      width: 400, height: 400, rand: () => 0, colorScheme: SCHEME,
      params: { granularity: 1 },
    });
    expect(explicit.u_causticScale).toBe(implicit.u_causticScale);
    expect(explicit.u_baseSize).toBe(implicit.u_baseSize);
  });

  it('CPU render at seed-drawn granularity == default render (byte-identical)', () => {
    // pgen#3474: granularity now seed-randomizes like any slider, so the default
    // (params absent) render draws it from the seed rather than pinning to 1.
    // The default reproduces byte-exactly only when granularity is pinned to
    // that seed-drawn value.
    const g = getEffectiveParams(SEED, glass.paramDefs ?? [], createRandom).granularity;
    for (const [w, h] of SIZES) {
      const def = render(w, h, undefined, undefined, undefined);
      const pinned = render(w, h, { granularity: g }, undefined, undefined);
      expect(pinned).toBe(def);
    }
  });

  it('CPU render changes when granularity changes (baseSize-driven shard layout differs)', () => {
    const g1 = render(400, 400, { granularity: 1 }, undefined, undefined);
    const g2 = render(400, 400, { granularity: 2 }, undefined, undefined);
    expect(g2).not.toBe(g1);
  });

  it('ships a default modulation preset (drift) that is an active modulation', () => {
    const preset = glass.defaultModulations;
    expect(preset).toBeDefined();
    expect(hasActiveModulation(glass.paramDefs, preset)).toBe(true);
    const x = preset!.noiseOffsetX.sources[0];
    const y = preset!.noiseOffsetY.sources[0];
    expect(x).toEqual({ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0.25 });
    expect(y).toEqual({ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 });
    expect(preset!.noiseOffsetX.depths).toEqual([DEPTH]);
    expect(preset!.noiseOffsetY.depths).toEqual([DEPTH]);
  });

  it('carries the GPU shader module with offset uniforms (no time math)', async () => {
    expect(glass.gpu).toBeDefined();
    const src = (await glass.gpu!.loadFragSource());
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/\/\/[^\n]*/g, ' ');
    expect(code).toContain('uniform float u_noiseOffsetX;');
    expect(code).toContain('uniform float u_noiseOffsetY;');
    expect(code).not.toContain('u_timeRadius');
    expect(code).not.toContain('DURATION_SEC');
  });

  // ── (a) Byte-stable static ────────────────────────────────────────────────
  // POST-pgen#3592 self-snapshot: this seed's own causticAmount resolves non-zero,
  // so this is NOT the old causticAmount=0 static-glass look — it's the current
  // unified pattern's output re-pinned as the byte-stability baseline.
  describe('(a) byte-stable static — post-#3592 self-snapshot', () => {
    for (const [w, h] of SIZES) {
      it(`${w}×${h} default params (causticAmount=0), no modulation == captured static baseline`, () => {
        const hash = render(w, h, undefined, undefined, undefined);
        expect(hash).toBe(fx.static[`${w}x${h}`]);
      });
    }
  });

  // ── (d) Static byte-stable gate ───────────────────────────────────────────
  describe('(d) static-byte-stable gate (causticAmount=0)', () => {
    const disabled: Record<string, ParamModulation> = {
      noiseOffsetX: {
        paramKey: 'noiseOffsetX',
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
  // With causticAmount set to the drift default (18), test the offset injection.
  describe('(b) default preset reproduces circularTimeOffset drift (byte-exact, with causticAmount=18)', () => {
    const preset = glass.defaultModulations!;
    for (const [w, h] of [[400, 400]] as [number, number][]) {
      for (const f of fx.driftFrameIndices) {
        it(`${w}×${h} frame ${f}: preset-resolved == manual cos/sin injection`, () => {
          const tau = (timeSecForFrame(f, FPS) / T) % 1;
          const manual = render(
            w,
            h,
            {
              noiseOffsetX: Math.cos(2 * Math.PI * tau) * DEPTH,
              noiseOffsetY: Math.sin(2 * Math.PI * tau) * DEPTH,
              causticAmount: CAUSTIC_AMOUNT,
            },
            f,
            undefined,
          );
          const presetResolved = render(w, h, {
            noiseOffsetX: 0,
            noiseOffsetY: 0,
            causticAmount: CAUSTIC_AMOUNT,
          }, f, preset);
          expect(presetResolved).toBe(manual);
        });
      }
    }

    it('the caustic drift actually moves: two phases differ when causticAmount > 0', () => {
      const params = { noiseOffsetX: 0, noiseOffsetY: 0, causticAmount: CAUSTIC_AMOUNT };
      const f0 = render(400, 400, params, fx.driftFrameIndices[1], preset);
      const f2 = render(400, 400, params, fx.driftFrameIndices[3], preset);
      expect(f0).not.toBe(f2);
    });
  });
});
