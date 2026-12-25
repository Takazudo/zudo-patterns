/**
 * Wave 5 batch 2 (pgen#2055) — moire + moire-drift unification.
 *
 * CPU-vs-CPU acceptance tests (no browser):
 *
 *   (a) Byte-stable static: the unified `moire` with default params and
 *       NO modulation renders byte-identical to the captured POST-pgen#3592 static
 *       `moire` baseline, at BOTH 1280×600 and 400×400. This is now a
 *       within-build byte-stability self-snapshot, NOT a cross-code match
 *       against pre-epic output — pgen#3592 (Param Parity) made generate()
 *       seed-randomize layerCount/angleDeltaScale via getStaticParamKeys(paramDefs)
 *       (replacing the old hand-written key list, which pinned both at their
 *       defaultValues). layerCount resolving to 3 (instead of the pinned default
 *       2) ALSO shifts the downstream rand() draw count: each layer beyond the
 *       first draws 2 extra rand() calls for angleDelta plus the per-layer
 *       spacingVarSign/alpha draws, so a 3rd layer adds 4 more rand() calls than
 *       the old 2-layer-pinned code ever consumed. The fixture was regenerated
 *       against the unified pattern's own current output.
 *
 *   (b) Default-preset drift parity: the unified pattern rendered WITH the
 *       bundled default preset + explicit motion-params=0 (via the §8 CPU
 *       modulation pre-pass) is byte-identical to the SAME pattern rendered
 *       with the motion params injected manually. This proves the LFO evaluation
 *       is consistent with manual injection on the same noise field.
 *
 *   (d) Static byte-stable gate: render(mod undefined) === render(mod
 *       {enabled:false}) === render(mod {}) === the POST-pgen#3592 static baseline
 *       (self-snapshot, same one asserted by test (a)).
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
import { moire } from '../moire.js';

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
  'moire-unify-baseline.json',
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
  if (modulations && hasActiveModulation(moire.paramDefs, modulations)) {
    const center = {
      ...getEffectiveParams(SEED, moire.paramDefs ?? [], createRandom),
      ...(params ?? {}),
    };
    effective = resolveModulatedParams({
      baseParams: params,
      modulations,
      paramDefs: moire.paramDefs,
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
  moire.generate(ctx, opts);
  return sha256(new Uint8Array(canvas.toBuffer('raw')));
}

describe('moire unification (#2055 batch 2)', () => {
  it('exposes the 6-param list: 3 static + layerRotation/layerTranslation (motion-offset) + granularity (#2097)', () => {
    const keys = (moire.paramDefs ?? []).map((d) => d.key);
    // pgen#2459: angleDeltaScale added as an advanced hidden-param slider.
    expect(keys).toEqual(['layerCount', 'lineSpacing', 'lineWidth', 'layerRotation', 'layerTranslation', 'angleDeltaScale', 'granularity']);
    for (const key of ['layerRotation', 'layerTranslation']) {
      const d = (moire.paramDefs ?? []).find((p) => p.key === key);
      expect(d?.type).toBe('slider');
      expect(d?.type === 'slider' && d.defaultValue).toBe(0);
    }
    // Per pgen#2185 expose-all, these sliders are now (motion-offset).
    for (const key of ['lineSpacing', 'lineWidth']) {
      const d = (moire.paramDefs ?? []).find((p) => p.key === key);
      expect(d?.type).toBe('slider');
    }
  });

  it('ships a default modulation preset that is active', () => {
    const preset = moire.defaultModulations;
    expect(preset).toBeDefined();
    expect(hasActiveModulation(moire.paramDefs, preset)).toBe(true);
    const rot = preset!.layerRotation.sources[0];
    const trans = preset!.layerTranslation.sources[0];
    expect(rot).toMatchObject({ kind: 'lfo', waveform: 'sawtooth', rate: 1 });
    expect(trans).toMatchObject({ kind: 'lfo', waveform: 'sawtooth', rate: 1 });
  });

  it('carries the GPU shader module with motion uniforms (no time math)', async () => {
    expect(moire.gpu).toBeDefined();
    const src = (await moire.gpu!.loadFragSource());
    const code = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
    expect(code).toContain('uniform float u_layerRotation;');
    expect(code).toContain('uniform float u_layerTranslation;');
    expect(code).not.toContain('u_timeSec');
    expect(code).not.toContain('u_rotationCycles');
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
      layerRotation: {
        paramKey: 'layerRotation',
        enabled: false,
        sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
        depths: [Math.PI],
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

  // ── (b) Default preset == manual injection ────────────────────────────────
  describe('(b) default preset reproduces sawtooth motion (byte-exact)', () => {
    const preset = moire.defaultModulations!;
    for (const [w, h] of SIZES) {
      for (const f of fx.driftFrameIndices) {
        it(`${w}×${h} frame ${f}: preset-resolved == manual injection`, () => {
          const timeSec = timeSecForFrame(f, FPS);
          const tau = (timeSec / T) % 1;
          // Manual injection: evalSource gives the same value as the LFO.
          const rotSrc = preset.layerRotation.sources[0];
          const rotDepth = preset.layerRotation.depths[0];
          const transSrc = preset.layerTranslation.sources[0];
          const transDepth = preset.layerTranslation.depths[0];
          const manualRot = rotDepth * evalSource(rotSrc, timeSec, T);
          const manualTrans = transDepth * evalSource(transSrc, timeSec, T);

          const manual = render(
            w, h,
            { layerRotation: manualRot, layerTranslation: manualTrans },
            f,
            undefined,
          );
          const presetResolved = render(
            w, h,
            { layerRotation: 0, layerTranslation: 0 },
            f,
            preset,
          );
          expect(presetResolved).toBe(manual);
          void tau; // used for documentation
        });
      }
    }

    it('the motion modulates non-trivially: frame 1 differs from frame 0', () => {
      // Use frames 0 (layerRotation=-π) and 1 (layerRotation changes slightly)
      // to prove the motion param does affect the output.
      // Frame 0: sawtooth at tNorm=0 → layerRotation = depth * (-1) = -π
      // Frame 1: tNorm ≈ 0.008 → different value
      const f0 = render(400, 400, { layerRotation: 0, layerTranslation: 0 }, fx.driftFrameIndices[0], preset);
      const f1 = render(400, 400, { layerRotation: 0, layerTranslation: 0 }, 1, preset);
      expect(f0).not.toBe(f1);
    });
  });

  // ── Pattern Granularity Refactor (pgen#2097, moire = B-lin) ────────────────────
  // moire gains a dedicated `granularity` slider (default 1) replacing the former
  // global `options.zoom` (which divided BOTH lineSpacing and lineWidth). Default
  // 1 must render byte-identically to the captured zoom=1 baseline; a non-default
  // value must change the output.
  describe('granularity (#2097 — B-lin dedicated slider)', () => {
    it('exposes a granularity slider: default 1, range 0.2–5, granularity flag set', () => {
      const def = (moire.paramDefs ?? []).find((p) => p.key === 'granularity');
      expect(def?.type).toBe('slider');
      expect(def?.type === 'slider' && def.defaultValue).toBe(1);
      expect(def?.type === 'slider' && def.min).toBe(0.2);
      expect(def?.type === 'slider' && def.max).toBe(5);
      // M1 flag — load-bearing for the byte-exact (b)/(d) modulation tests above.
      expect(def?.type === 'slider' && (def as { granularity?: boolean }).granularity).toBe(true);
    });

    for (const [w, h] of SIZES) {
      it(`${w}×${h}: seed-drawn granularity == captured static baseline`, () => {
        // pgen#3474: granularity now seed-randomizes like any slider, so the default
        // render draws it from the seed (no longer == explicit granularity=1). It
        // reproduces byte-exactly when pinned to that seed-drawn value, and that
        // default render is what the static baseline captures.
        const g = getEffectiveParams(SEED, moire.paramDefs ?? [], createRandom).granularity;
        const def = render(w, h, undefined, undefined, undefined);
        const pinned = render(w, h, { granularity: g }, undefined, undefined);
        expect(pinned).toBe(def);
        expect(def).toBe(fx.static[`${w}x${h}`]);
      });

      it(`${w}×${h}: granularity≠1 changes the rendered output`, () => {
        const base = render(w, h, { granularity: 1 }, undefined, undefined);
        const denser = render(w, h, { granularity: 2 }, undefined, undefined);
        expect(denser).not.toBe(base);
      });
    }

    it('GPU buildUniforms routes granularity (replaces former u_zoom-fold)', () => {
      const mk = (granularity: number) =>
        moire.gpu!.buildUniforms!({
          width: 400, height: 400, rand: () => 0, colorScheme: SCHEME,
          params: { granularity },
        });
      const base = mk(1);
      const g2 = mk(2);
      // lineSpacing / granularity  →  baseSpacing halves at granularity=2
      expect(g2.u_baseSpacing as number).toBeCloseTo((base.u_baseSpacing as number) / 2, 6);
      // lineWidth / granularity  →  lineHalfWidth halves at granularity=2
      expect(g2.u_lineHalfWidth as number).toBeCloseTo((base.u_lineHalfWidth as number) / 2, 6);
    });
  });
});
