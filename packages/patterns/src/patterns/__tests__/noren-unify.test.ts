/**
 * Param Modulation unification (pgen#2064) — noren.
 *
 * noren is a SINGLE pattern (no `-drift` twin), CPU-only (no `.frag`). The old
 * animation was driven by an internal `phaseTime = (2π / DURATION_SEC) * timeSec`
 * ramp injected into the sway sine. That ramp is now the (motion-offset) motion
 * param `swayPhase` (radians), reproduced by a sawtooth LFO at rate 1, depth π.
 *
 * CPU-vs-CPU acceptance tests:
 *
 *   (a) Byte-stable static: unified noren with default params (swayPhase=0) and
 *       no modulation renders byte-identical to the captured POST-pgen#3592 static
 *       baseline — a within-build self-snapshot, NOT a cross-code match against
 *       pre-epic output. pgen#3592 (Param Parity) made generate() seed-randomize
 *       depthShadeFloor/depthAlphaFloor/stripWidthRatio via
 *       getStaticParamKeys(paramDefs) (replacing the old hand-written key list,
 *       which pinned all three at their defaultValues). All three are inert
 *       scalars that don't gate any rand()-consuming branch (noren never
 *       advances rand() inside its per-frame render loop at all), so the draw
 *       count is unchanged — only the WRITTEN values differ, hence the fixture
 *       was regenerated against the unified pattern's own current output.
 *
 *   (b) Default-preset parity: unified + defaultPreset + swayPhase=0 at frame f
 *       is byte-identical to the same pattern with swayPhase manually set to the
 *       resolved LFO value. (Proves the §8 pre-pass == manual injection.)
 *
 *   (d) Static gate: undefined === empty === disabled === static baseline.
 *
 * NOTE on the OLD animated frames: the fixture stores them (animatedNote) but
 * they are NOT asserted. Per the Convention 1 corollary the unified pattern
 * reproduces the legacy MOTION (test b), not the legacy animated pixels.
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
import { noren } from '../noren.js';

const FIXTURE_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'noren-unify-baseline.json',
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
  if (modulations && hasActiveModulation(noren.paramDefs, modulations)) {
    const center = {
      ...getEffectiveParams(SEED, noren.paramDefs ?? [], createRandom),
      ...(params ?? {}),
    };
    effective = resolveModulatedParams({
      baseParams: params,
      modulations,
      paramDefs: noren.paramDefs,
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
  noren.generate(ctx, opts);
  return sha256(new Uint8Array(canvas.toBuffer('raw')));
}

describe('noren unification (#2064)', () => {
  it('exposes the 7-param list: 6 static + swayPhase (motion-offset)', () => {
    const keys = (noren.paramDefs ?? []).map((d) => d.key);
    // pgen#2459: depthShadeFloor, depthAlphaFloor, stripWidthRatio added as advanced hidden-param sliders.
    expect(keys).toEqual([
      'stripDensity',
      'depthRows',
      'swayAmp',
      'stiffness',
      'minLength',
      'sliceHeight',
      'swayPhase',
      'depthShadeFloor',
      'depthAlphaFloor',
      'stripWidthRatio',
    ]);
    const swayPhaseDef = (noren.paramDefs ?? []).find((p) => p.key === 'swayPhase');
    expect(swayPhaseDef?.type).toBe('slider');
    expect(swayPhaseDef?.type === 'slider' && swayPhaseDef.defaultValue).toBe(0);
  });

  it('ships an active default modulation preset for swayPhase (sawtooth, depth π)', () => {
    const preset = noren.defaultModulations;
    expect(preset).toBeDefined();
    expect(hasActiveModulation(noren.paramDefs, preset)).toBe(true);
    const src = preset!.swayPhase.sources[0];
    expect(src).toMatchObject({ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0.5 });
    expect(preset!.swayPhase.depths).toEqual([Math.PI]);
  });

  it('is CPU-only (no GPU shader module)', () => {
    expect(noren.gpu).toBeUndefined();
  });

  // ── (a) Byte-stable static ────────────────────────────────────────────────
  describe('(a) byte-stable static — post-#3592 self-snapshot', () => {
    for (const [w, h] of SIZES) {
      it(`${w}×${h} default params (swayPhase=0), no modulation == captured static baseline`, () => {
        const hash = render(w, h, undefined, undefined, undefined);
        expect(hash).toBe(fx.static[`${w}x${h}`]);
      });
    }
  });

  // ── (d) Static byte-stable gate ───────────────────────────────────────────
  describe('(d) static-byte-stable gate', () => {
    const disabled: Record<string, ParamModulation> = {
      swayPhase: {
        paramKey: 'swayPhase',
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
  describe('(b) default preset reproduces sawtooth phase sweep (byte-exact)', () => {
    const preset = noren.defaultModulations!;
    for (const [w, h] of SIZES) {
      for (const f of fx.driftFrameIndices) {
        it(`${w}×${h} frame ${f}: preset-resolved == manual injection`, () => {
          const timeSec = timeSecForFrame(f, FPS);
          const src = preset.swayPhase.sources[0];
          const depth = preset.swayPhase.depths[0];
          const manualSwayPhase = depth * evalSource(src, timeSec, T);

          const manual = render(w, h, { swayPhase: manualSwayPhase }, f, undefined);
          const presetResolved = render(w, h, { swayPhase: 0 }, f, preset);
          expect(presetResolved).toBe(manual);
        });
      }
    }

    it('sway actually moves: two phases differ', () => {
      const f1 = render(400, 400, { swayPhase: 0 }, fx.driftFrameIndices[1], preset);
      const f3 = render(400, 400, { swayPhase: 0 }, fx.driftFrameIndices[3], preset);
      expect(f1).not.toBe(f3);
    });

    it('loop is seamless: frame 0 == frame N (= fps * durationSec)', () => {
      const frameN = FPS * T;
      const f0 = render(400, 400, { swayPhase: 0 }, 0, preset);
      const fN = render(400, 400, { swayPhase: 0 }, frameN, preset);
      expect(fN).toBe(f0);
    });
  });
});
