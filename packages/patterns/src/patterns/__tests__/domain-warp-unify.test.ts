/**
 * Wave 4 (pgen#2053) — domain-warp + domain-warp-drift unification (THE TEMPLATE).
 *
 * CPU-vs-CPU acceptance tests (no browser):
 *
 *   (a) Byte-stable static: the unified `domain-warp` with default params and
 *       NO modulation renders byte-identical to the captured pre-epic static
 *       `domain-warp` baseline, at BOTH 1280×600 and 400×400. This is the
 *       Convention-1 (preserve-noise-seed) guarantee — the unified pattern adds
 *       two offset sliders but randomizes ONLY the 3 original static sliders, so
 *       the noise field is seeded from the same rand stream.
 *
 *   (b) Default-preset drift parity: the unified pattern rendered WITH the
 *       bundled default preset + explicit offsets=0 (via the §8 CPU modulation
 *       pre-pass) is byte-identical to the SAME pattern rendered with the offset
 *       params injected manually as `circularTimeOffset(t, T, depth)` =
 *       `(cos 2πτ, sin 2πτ)·depth`. This proves the modulation engine + the
 *       phase pair (X phase 0.25, Y phase 0 — see the unified pattern's
 *       defaultModulations note) reproduces the legacy drift EXACTLY, on the
 *       SAME noise field. Both rows are byte-exact at t ∈ {0, T/4, T/2, 3T/4}.
 *
 *       NOTE: (b) is NOT compared against the captured `domain-warp-drift`
 *       hashes. The old drift consumed 4 randomizeDefaults() rand() calls (incl.
 *       timeRadius) before seeding its noise field; the unified pattern consumes
 *       3 (Convention 1). A different rand-consumption count ⇒ a different noise
 *       field, so old-drift hashes can never match — this is the intended,
 *       unavoidable unification cost (the swirl SHAPES match the old STATIC
 *       domain-warp; the MOTION matches the old drift). See the fixture's
 *       `driftNote` and the Wave 4 template doc.
 *
 *   (d) Static byte-stable gate: render(mod undefined) === render(mod
 *       {enabled:false}) === render(mod {}) === the pre-epic static baseline.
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
import { domainWarp } from '../domain-warp.js';

// node-canvas Path2D polyfill (same stub used in other generator tests).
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
  'domain-warp-unify-baseline.json',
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
const DEPTH = 2; // legacy timeRadius default — the default preset depth

function sha256(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

/**
 * Render the unified domain-warp at a frame, applying the §8 CPU modulation
 * pre-pass exactly as src/renderer.ts does (center = seed-effective map with
 * user params on top, when a modulation is active).
 */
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
  if (modulations && hasActiveModulation(domainWarp.paramDefs, modulations)) {
    const center = {
      ...getEffectiveParams(SEED, domainWarp.paramDefs ?? [], createRandom),
      ...(params ?? {}),
    };
    effective = resolveModulatedParams({
      baseParams: params,
      modulations,
      paramDefs: domainWarp.paramDefs,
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
  domainWarp.generate(ctx, opts);
  return sha256(new Uint8Array(canvas.toBuffer('raw')));
}

describe('domain-warp unification (#2053)', () => {
  it('exposes the 5-param list: 3 static + noiseOffsetX/Y (motion-offset)', () => {
    const keys = (domainWarp.paramDefs ?? []).map((d) => d.key);
    expect(keys).toEqual(['noiseScale', 'warpStrength', 'octaves', 'noiseOffsetX', 'noiseOffsetY']);
    const offsetDefs = (domainWarp.paramDefs ?? []).filter(
      (d) => d.key === 'noiseOffsetX' || d.key === 'noiseOffsetY',
    );
    for (const d of offsetDefs) {
      expect(d.type).toBe('slider');
      expect(d.type).toBe('slider');
      expect(d.type === 'slider' && d.defaultValue).toBe(0);
    }
    // Per pgen#2185 expose-all, these sliders are now (motion-offset).
    for (const key of ['noiseScale', 'warpStrength', 'octaves']) {
      const d = (domainWarp.paramDefs ?? []).find((p) => p.key === key);
      expect(d?.type).toBe('slider');
    }
  });

  // ── Pattern Granularity Refactor (pgen#2096) — A-type relabel of noiseScale ────
  it('noiseScale is the granularity control: relabelled, NO granularity flag (stays seed-randomized)', () => {
    const def = (domainWarp.paramDefs ?? []).find((d) => d.key === 'noiseScale');
    expect(def?.type).toBe('slider');
    if (def?.type === 'slider') {
      // A-type: relabel only — keep range/default/step, DO NOT set the flag.
      expect(def.label).toBe('Noise Scale (Granularity)');
      expect(def.granularity).toBeFalsy();
      expect(def.min).toBe(0.001);
      expect(def.max).toBe(0.02);
      expect(def.step).toBe(0.001);
      expect(def.defaultValue).toBe(0.004);
    }
  });

  it('buildUniforms drops the former * zoom: u_noiseScale equals the raw noiseScale slider value', () => {
    const u = domainWarp.gpu!.buildUniforms!({
      width: 400, height: 400, rand: () => 0, colorScheme: SCHEME,
      params: { noiseScale: 0.01, warpStrength: 100 },
    });
    // Former code multiplied by zoom; now u_noiseScale is the raw slider value.
    expect(u.u_noiseScale).toBeCloseTo(0.01, 9);
    // warpScale = warpStrength * noiseScale (zoom factors cancelled out).
    expect(u.u_warpScale as number).toBeCloseTo(100 * 0.01, 9);
  });

  it('ships a default modulation preset (drift) that is an active modulation', () => {
    const preset = domainWarp.defaultModulations;
    expect(preset).toBeDefined();
    expect(hasActiveModulation(domainWarp.paramDefs, preset)).toBe(true);
    // X = sine rate 1 phase 0.25 (== cos); Y = sine rate 1 phase 0 (== sin).
    const x = preset!.noiseOffsetX.sources[0];
    const y = preset!.noiseOffsetY.sources[0];
    expect(x).toEqual({ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0.25 });
    expect(y).toEqual({ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 });
    expect(preset!.noiseOffsetX.depths).toEqual([DEPTH]);
    expect(preset!.noiseOffsetY.depths).toEqual([DEPTH]);
  });

  it('carries the GPU shader module with offset uniforms (no time math)', async () => {
    expect(domainWarp.gpu).toBeDefined();
    const src = (await domainWarp.gpu!.loadFragSource());
    // Strip comments so we assert on CODE, not the doc-header prose (which still
    // mentions the removed uniforms to explain the unification).
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/\/\/[^\n]*/g, ' ');
    // New offset uniforms present (declared in code).
    expect(code).toContain('uniform float u_noiseOffsetX;');
    expect(code).toContain('uniform float u_noiseOffsetY;');
    // Legacy drift time-math removed from the shader CODE.
    expect(code).not.toContain('u_timeRadius');
    expect(code).not.toContain('u_timeSec');
    // §7 modulation-gated palette smoothing present.
    expect(code).toContain('u_modActive == 0.0');
    expect(code).toContain('mix(paletteRGB');
  });

  // ── (a) Byte-stable static ────────────────────────────────────────────────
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
  describe('(b) default preset reproduces circularTimeOffset drift (byte-exact)', () => {
    const preset = domainWarp.defaultModulations!;
    for (const [w, h] of SIZES) {
      for (const f of fx.driftFrameIndices) {
        it(`${w}×${h} frame ${f}: preset-resolved == manual cos/sin injection`, () => {
          const tau = (timeSecForFrame(f, FPS) / T) % 1;
          // Manual injection: explicit offset params = circularTimeOffset, NO modulation.
          const manual = render(
            w,
            h,
            {
              noiseOffsetX: Math.cos(2 * Math.PI * tau) * DEPTH,
              noiseOffsetY: Math.sin(2 * Math.PI * tau) * DEPTH,
            },
            f,
            undefined,
          );
          // Preset resolution: explicit offsets=0 center (Convention 2) + default preset.
          const presetResolved = render(w, h, { noiseOffsetX: 0, noiseOffsetY: 0 }, f, preset);
          expect(presetResolved).toBe(manual);
        });
      }
    }

    it('the drift actually moves: two phases differ', () => {
      const f0 = render(400, 400, { noiseOffsetX: 0, noiseOffsetY: 0 }, fx.driftFrameIndices[1], preset);
      const f2 = render(400, 400, { noiseOffsetX: 0, noiseOffsetY: 0 }, fx.driftFrameIndices[3], preset);
      expect(f0).not.toBe(f2);
    });
  });
});
