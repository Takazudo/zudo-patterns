/**
 * Wave 5 batch 2 (pgen#2055) — rain-lines + rain-lines-drift unification.
 *
 * CPU-vs-CPU acceptance tests:
 *
 *   (a) Byte-stable static: the unified `rain-lines` with default params (scrollY=0)
 *       renders byte-identical to the captured POST-pgen#3592 static `rain-lines`
 *       baseline — a within-build self-snapshot, NOT a cross-code match against
 *       pre-epic output. pgen#3592 (Param Parity) made generate() seed-randomize
 *       angleJitter via getStaticParamKeys(paramDefs) (replacing the old
 *       hand-written key list, which pinned it at its defaultValue). angleJitter
 *       is an inert scalar — it only scales an already-drawn rand() value
 *       (`(rand() - 0.5) * angleJitterSpread`) — so the draw count is unchanged;
 *       only the WRITTEN value differs, hence the fixture was regenerated
 *       against the unified pattern's own current output.
 *
 *   (b) Default-preset parity: unified + defaultPreset + scrollY=0 at frame f is
 *       byte-identical to the same pattern with scrollY manually set to the LFO value.
 *
 *   (d) Static gate: undefined === empty === disabled === the POST-pgen#3592 static
 *       baseline (self-snapshot, same one asserted by test (a)).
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
import { rainLines } from '../rain-lines.js';

const FIXTURE_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'rain-lines-unify-baseline.json',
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
  const canvas = renderCanvas(width, height, params, frameIndex, modulations);
  return sha256(new Uint8Array(canvas.toBuffer('raw')));
}

function renderCanvas(
  width: number,
  height: number,
  params: Record<string, number> | undefined,
  frameIndex: number | undefined,
  modulations: Record<string, ParamModulation> | undefined,
) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const timeSec = frameIndex === undefined ? undefined : timeSecForFrame(frameIndex, FPS);

  let effective = params;
  if (modulations && hasActiveModulation(rainLines.paramDefs, modulations)) {
    const center = {
      ...getEffectiveParams(SEED, rainLines.paramDefs ?? [], createRandom),
      ...(params ?? {}),
    };
    effective = resolveModulatedParams({
      baseParams: params,
      modulations,
      paramDefs: rainLines.paramDefs,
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
  rainLines.generate(ctx, opts);
  return canvas;
}

function rainCoverage(
  width: number,
  height: number,
  params: Record<string, number> | undefined,
  frameIndex: number | undefined,
  modulations: Record<string, ParamModulation> | undefined,
): { nonBackgroundPixels: number; coveredRows: number } {
  const canvas = renderCanvas(width, height, params, frameIndex, modulations);
  const data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
  const bg = SCHEME.palette[0];
  const bgR = Number.parseInt(bg.slice(1, 3), 16);
  const bgG = Number.parseInt(bg.slice(3, 5), 16);
  const bgB = Number.parseInt(bg.slice(5, 7), 16);
  let nonBackgroundPixels = 0;
  let coveredRows = 0;
  for (let y = 0; y < height; y++) {
    let rowCovered = false;
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      if (data[offset] !== bgR || data[offset + 1] !== bgG || data[offset + 2] !== bgB) {
        nonBackgroundPixels++;
        rowCovered = true;
      }
    }
    if (rowCovered) coveredRows++;
  }
  return { nonBackgroundPixels, coveredRows };
}

describe('rain-lines unification (#2055 batch 2)', () => {
  it('exposes the 8-param list: 5 static + scrollY (motion-offset) + angleJitter (#2460) + granularity (#2098)', () => {
    const keys = (rainLines.paramDefs ?? []).map((d) => d.key);
    expect(keys).toEqual([
      'density',
      'windAngle',
      'depthLayers',
      'lineLength',
      'thickness',
      'scrollY',
      'angleJitter',
      'granularity',
    ]);
    const scrollYDef = (rainLines.paramDefs ?? []).find((p) => p.key === 'scrollY');
    expect(scrollYDef?.type).toBe('slider');
    expect(scrollYDef?.type === 'slider' && scrollYDef.defaultValue).toBe(0);
  });

  // ── Granularity (pgen#2098, B-type) ───────────────────────────────────────────
  it('granularity slider: B-type spec (flag set, default 1, 0.2–5, modulatable per #2185)', () => {
    const g = (rainLines.paramDefs ?? []).find((p) => p.key === 'granularity');
    expect(g?.type).toBe('slider');
    if (g?.type !== 'slider') throw new Error('granularity must be a slider');
    expect(g.granularity).toBe(true);
    expect(g.defaultValue).toBe(1);
    expect(g.min).toBe(0.2);
    expect(g.max).toBe(5);
    expect(g.step).toBe(0.05);
    // Granularity IS (motion-offset) per pgen#2185 carve-out (zoom-breathing profile).
    expect(g.label).toBe('Granularity');
  });

  describe('granularity (#2098): seed-drawn parity + non-default changes output', () => {
    for (const [w, h] of SIZES) {
      it(`${w}×${h}: seed-drawn granularity == default == static baseline`, () => {
        // pgen#3474: granularity now seed-randomizes like any slider, so the default
        // render draws it from the seed rather than pinning to 1. It reproduces
        // byte-exactly when pinned to that seed-drawn value, and that default
        // render is exactly what the static baseline captures.
        const g = getEffectiveParams(SEED, rainLines.paramDefs ?? [], createRandom).granularity;
        const def = render(w, h, undefined, undefined, undefined);
        const pinned = render(w, h, { granularity: g }, undefined, undefined);
        expect(pinned).toBe(def);
        expect(def).toBe(fx.static[`${w}x${h}`]);
      });

      it(`${w}×${h}: granularity≠ the seed-drawn value changes the render`, () => {
        const def = render(w, h, undefined, undefined, undefined);
        const coarser = render(w, h, { granularity: 2 }, undefined, undefined);
        const finer = render(w, h, { granularity: 0.5 }, undefined, undefined);
        expect(coarser).not.toBe(def);
        expect(finer).not.toBe(def);
        expect(coarser).not.toBe(finer);
      });
    }
  });

  it('ships an active default modulation preset for scrollY', () => {
    const preset = rainLines.defaultModulations;
    expect(preset).toBeDefined();
    expect(hasActiveModulation(rainLines.paramDefs, preset)).toBe(true);
    const src = preset!.scrollY.sources[0];
    expect(src).toMatchObject({ kind: 'lfo', waveform: 'sawtooth', rate: 1 });
    expect(preset!.scrollY.depths).toEqual([1.0]);
  });

  it('carries the GPU shader module with u_scrollY and u_angleJitter (#2460) (no time math)', async () => {
    expect(rainLines.gpu).toBeDefined();
    const src = (await rainLines.gpu!.loadFragSource());
    const code = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
    expect(code).toContain('uniform float u_scrollY;');
    // pgen#2460: angleJitter is now a slider; the GPU shader must use u_angleJitter uniform.
    expect(code).toContain('uniform float u_angleJitter;');
    expect(code).not.toContain('DURATION_SEC');
    expect(code).not.toContain('u_timeSec');
  });

  // ── (a) Byte-stable static ────────────────────────────────────────────────
  describe('(a) byte-stable static — post-#3592 self-snapshot', () => {
    for (const [w, h] of SIZES) {
      it(`${w}×${h} default params (scrollY=0), no modulation == captured static baseline`, () => {
        const hash = render(w, h, undefined, undefined, undefined);
        expect(hash).toBe(fx.static[`${w}x${h}`]);
      });
    }
  });

  // ── (d) Static byte-stable gate ───────────────────────────────────────────
  describe('(d) static-byte-stable gate', () => {
    const disabled: Record<string, ParamModulation> = {
      scrollY: {
        paramKey: 'scrollY',
        enabled: false,
        sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
        depths: [1.0],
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
  describe('(b) default preset reproduces sawtooth scroll (byte-exact)', () => {
    const preset = rainLines.defaultModulations!;
    for (const [w, h] of SIZES) {
      for (const f of fx.driftFrameIndices) {
        it(`${w}×${h} frame ${f}: preset-resolved == manual injection`, () => {
          const timeSec = timeSecForFrame(f, FPS);
          const scrollSrc = preset.scrollY.sources[0];
          const scrollDepth = preset.scrollY.depths[0];
          const manualScrollY = scrollDepth * evalSource(scrollSrc, timeSec, T);

          const manual = render(w, h, { scrollY: manualScrollY }, f, undefined);
          const presetResolved = render(w, h, { scrollY: 0 }, f, preset);
          expect(presetResolved).toBe(manual);
        });
      }
    }

    it('scroll actually moves: phases separated by half a height differ', () => {
      const phaseStart = render(400, 400, { scrollY: 0 }, fx.driftFrameIndices[0], preset);
      const phaseHalfHeight = render(400, 400, { scrollY: 0 }, fx.driftFrameIndices[1], preset);
      expect(phaseStart).not.toBe(phaseHalfHeight);
    });
  });

  describe('nonzero CPU scroll wrapping (#4843)', () => {
    it.each([
      [-0.75, 0.25],
      [-0.25, 0.75],
      [-1, 1],
    ])('is byte-periodic across one full height: scrollY=%s === %s', (a, b) => {
      expect(render(400, 400, { scrollY: a }, undefined, undefined)).toBe(
        render(400, 400, { scrollY: b }, undefined, undefined),
      );
    });

    it.each([-0.99, -0.75, 0.25, 0.75, 0.99])(
      'scrollY=%s keeps visible rain distributed through the frame',
      (scrollY) => {
        const coverage = rainCoverage(400, 400, { scrollY }, undefined, undefined);
        expect(coverage.nonBackgroundPixels).toBeGreaterThan(400);
        expect(coverage.coveredRows).toBeGreaterThan(200);
      },
    );

    it.each([0, 60, 119])(
      'default preset frame %s remains populated, including the near-end phase',
      (frameIndex) => {
        const coverage = rainCoverage(400, 400, { scrollY: 0 }, frameIndex, rainLines.defaultModulations);
        expect(coverage.nonBackgroundPixels).toBeGreaterThan(400);
        expect(coverage.coveredRows).toBeGreaterThan(200);
      },
    );
  });
});
