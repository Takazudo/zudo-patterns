/**
 * Wave 5 batch 2 (pgen#2055) — halftone + halftone-pulse unification.
 *
 * CPU-vs-CPU acceptance tests:
 *
 *   (a) Byte-stable static: unified `halftone` with pulsePhase=0 renders
 *       byte-identical to the captured POST-pgen#4742 static `halftone` baseline —
 *       a within-build self-snapshot. pgen#4742 intentionally changed the pre-1.0
 *       CPU image so Canvas2D and GLSL share hash-derived channel geometry and
 *       the parity-safe value-noise/fBm field.
 *
 *   (b) Default-preset parity: preset-resolved == manual pulsePhase injection.
 *
 *   (d) Static gate: pulsePhase=0 with no modulation == the same POST-pgen#3592
 *       static self-snapshot asserted by test (a).
 *
 * NOTE on halftone-pulse visual difference: the old halftone-pulse had a
 * SPATIAL radial wave (pulse = sin(dist*k - globalPhase*speed)), while the
 * new unified halftone uses a GLOBAL amplitude modulation (dotRadius *= 1+pulsePhase).
 * This is an intentional spec §9 simplification. The motion character at default
 * preset is a global "breathing" pulse, not a traveling radial wave — this is
 * documented in halftone.ts.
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
  getStaticParamKeys,
  hasActiveModulation,
  resolveModulatedParams,
  evalSource,
  timeSecForFrame,
  type ColorScheme,
  type ParamModulation,
  type PatternOptions,
  hashString,
  COLOR_SCHEMES,
} from '@takazudo/zudo-patterns-sdk';
import { halftone, DENSE_DOT_SPACING_PX } from '../halftone.js';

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
  'halftone-unify-baseline.json',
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
  if (modulations && hasActiveModulation(halftone.paramDefs, modulations)) {
    const center = {
      ...getEffectiveParams(SEED, halftone.paramDefs ?? [], createRandom),
      ...(params ?? {}),
    };
    effective = resolveModulatedParams({
      baseParams: params,
      modulations,
      paramDefs: halftone.paramDefs,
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
  halftone.generate(ctx, opts);
  return sha256(new Uint8Array(canvas.toBuffer('raw')));
}

function countBrowserProbeNonBlackPixels(
  width: number,
  height: number,
  slug: string,
  colorScheme: ColorScheme,
): number {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const opts: PatternOptions = {
    width,
    height,
    rand: createRandom(hashString(slug)),
    colorScheme,
    params: undefined,
    frameIndex: 0,
    timeSec: 0,
  };

  halftone.generate(ctx, opts);

  const sampleWidth = Math.min(width, 160);
  const sampleHeight = Math.min(height, 160);
  const sample = createCanvas(sampleWidth, sampleHeight);
  const sampleCtx = sample.getContext('2d');
  sampleCtx.drawImage(canvas, 0, 0, width, height, 0, 0, sampleWidth, sampleHeight);

  const data = sampleCtx.getImageData(0, 0, sampleWidth, sampleHeight).data;
  let nonBlackPixels = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i] ?? 0;
    const g = data[i + 1] ?? 0;
    const b = data[i + 2] ?? 0;
    const a = data[i + 3] ?? 0;
    if (a > 0 && (r !== 0 || g !== 0 || b !== 0)) {
      nonBlackPixels += 1;
    }
  }
  return nonBlackPixels;
}

describe('halftone unification (#2055 batch 2)', () => {
  it('exposes the expected param list including pulsePhase (motion-offset)', () => {
    const keys = (halftone.paramDefs ?? []).map((d) => d.key);
    expect(keys).toContain('dotSpacing');
    expect(keys).toContain('channelCount');
    expect(keys).toContain('noiseOctaves');
    expect(keys).toContain('pulseAmplitude');
    expect(keys).toContain('pulseSpatialFreq');
    expect(keys).toContain('pulsePhase');
    const ppDef = (halftone.paramDefs ?? []).find((p) => p.key === 'pulsePhase');
    expect(ppDef?.type).toBe('slider');
    expect(ppDef?.type === 'slider' && ppDef.defaultValue).toBe(0);
  });

  it('ships an active default modulation preset for pulsePhase', () => {
    const preset = halftone.defaultModulations;
    expect(preset).toBeDefined();
    expect(hasActiveModulation(halftone.paramDefs, preset)).toBe(true);
    const src = preset!.pulsePhase.sources[0];
    expect(src).toMatchObject({ kind: 'lfo', waveform: 'sine' });
  });

  it('carries the GPU shader module with u_pulsePhase (no time math)', async () => {
    expect(halftone.gpu).toBeDefined();
    const src = (await halftone.gpu!.loadFragSource());
    const code = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
    expect(code).toContain('uniform float u_pulsePhase;');
    expect(code).not.toContain('DURATION_SEC');
    expect(code).not.toContain('globalPhase');
  });

  it('shares one dense-regime coverage rule with the CPU lane and still reconstructs subthreshold dense crops', async () => {
    const src = (await halftone.gpu!.loadFragSource());
    const code = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
    expect(code).toMatch(
      /hasCropWindow\s*=\s*u_paramCrop\.x\s*!=\s*0\.0[\s\S]*u_paramCrop\.w\s*!=\s*1\.0/,
    );
    expect(code).toContain('reconstructSubthresholdCrop = hasCropWindow && u_dotSpacing < 2.0');
    expect(code).toMatch(/dotRadius\s*>\s*0\.3\s*\|\|\s*\(reconstructSubthresholdCrop\s*&&\s*dotRadius\s*>\s*0\.0\)/);
    expect(code).toContain('fwidth(fragDist)');

    // pgen#5718 — the sub-1.1px regime runs dotPixelCoverage(), the GLSL twin of
    // dotPixelCoverage() in halftone.ts, at the nearest lattice node. The
    // retired hand-fitted gain survives ONLY in the (1.1, 2] blend band.
    expect(code).toContain(`const float DENSE_DOT_SPACING_PX = ${DENSE_DOT_SPACING_PX};`);
    expect(code).toContain('float dotPixelCoverage(float dist, float radius)');
    expect(code).toContain('u_dotSpacing <= DENSE_DOT_SPACING_PX');
    expect(code).toMatch(/alpha = clamp\(dotPixelCoverage\(length\(delta\), dotRadius\), 0\.0, 1\.0\)/);
    expect(code).not.toContain('const float DENSE_ENERGY_GAIN');
    expect(code).toContain('const float NEAR_DENSE_ENERGY_GAIN = 1.3');
    expect(code).toContain('1.0 - smoothstep(1.0, 2.0, u_dotSpacing)');

    // pgen#5718 cost contract. The dense branch samples ONE lattice node per
    // channel — the fragment's own cell. Summing the overlapping neighbours
    // instead is more nearly exact but costs ~3.25 fBm evaluations per channel
    // per fragment, which starved the main thread at a DPR 2 backing, so the
    // neighbourhood loop and its constants must not come back.
    expect(code).not.toContain('DENSE_NEIGHBOUR_RING');
    expect(code).not.toContain('denseRing');
    expect(code).not.toContain('reachSq');
    // octaves / noiseNormalizer stay hoisted into main(); deriving them inside
    // dotRadiusAtNode ran an exp2 per call.
    expect(code).toMatch(/float dotRadiusAtNode\(vec2 nodeCanvas, int octaves, float noiseNormalizer\)/);
    expect(code).not.toMatch(/dotRadiusAtNode[\s\S]{0,400}?exp2/);

    // The dense rule must not depend on screen-space derivatives at either DPR.
    const denseBranch = code.slice(
      code.indexOf('u_dotSpacing <= DENSE_DOT_SPACING_PX'),
      code.indexOf('} else {', code.indexOf('u_dotSpacing <= DENSE_DOT_SPACING_PX')),
    );
    expect(denseBranch).not.toContain('fwidth');
    // GLSL round() may resolve ties differently from JS Math.round(). Dense
    // selection must explicitly choose the same side of a half-cell boundary.
    expect(denseBranch).toContain('vec2 cell = floor(cellF + 0.5);');
    expect(denseBranch).not.toMatch(/\bround\s*\(/);

    const spacingFor = (dotSpacing: number, granularity: number) =>
      halftone.gpu!.buildUniforms!({
        width: 400,
        height: 400,
        rand: () => 0,
        colorScheme: SCHEME,
        params: { dotSpacing, granularity },
      }).u_dotSpacing as number;
    const smoothstep = (edge0: number, edge1: number, value: number) => {
      const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
      return t * t * (3 - 2 * t);
    };
    const denseWeight = (spacing: number) => 1 - smoothstep(1, 2, spacing);
    const macGpuA = spacingFor(16, 2.35);
    const macGpuB = spacingFor(5, 4.85);

    expect(macGpuA).toBeGreaterThan(2);
    expect(denseWeight(macGpuA)).toBe(0);
    expect(macGpuB).toBeCloseTo(1.030927835, 6);
    expect(macGpuB).toBeLessThanOrEqual(1.1);
    expect(denseWeight(macGpuB)).toBeGreaterThan(0.99);

    // pgen#4834 runtime payload: the fixed seed resolves to a 1.38px lattice and
    // max radius 0.359px. A low-noise crop can therefore put every dot below
    // the historical 0.3px cutoff even though the lattice is dense enough for
    // fixed-support reconstruction. Uncropped fixtures retain the cutoff.
    const issue4834Uniforms = halftone.gpu!.buildUniforms!({
      width: 400,
      height: 400,
      rand: () => 0,
      colorScheme: SCHEME,
      params: { dotSpacing: 6, granularity: 4.35, dotRadiusFrac: 0.26 },
    });
    const issue4834Spacing = issue4834Uniforms.u_dotSpacing as number;
    const issue4834MaxRadius = issue4834Uniforms.u_maxDotRadius as number;
    expect(issue4834Spacing).toBeLessThan(2);
    expect(issue4834MaxRadius).toBeGreaterThan(0.3);
    expect(0.3 / issue4834MaxRadius).toBeGreaterThan(0.8);

    // The exact cropped shader output is exercised by combo-4 in
    // animated-composer-integration-1211.spec.ts. Runtime evidence there also
    // disproves the original downsampling hypothesis:
    // source resolution and normalized crop cancel, yielding ~1 source pixel
    // per output fragment on both axes.
    expect((1200 * (1 / 3)) / 400).toBeCloseTo(1, 6);
    expect((603 * 0.6633499170812603) / 400).toBeCloseTo(1, 6);
  });

  // ── (a) Byte-stable static ────────────────────────────────────────────────
  // At pulsePhase=0: dotRadius = baseDotRadius * (1 + 0) = baseDotRadius (no
  // pulse modulation). POST-pgen#4742 self-snapshot — see header docstring.
  describe('(a) byte-stable static — post-#4742 self-snapshot', () => {
    for (const [w, h] of SIZES) {
      it(`${w}×${h} pulsePhase=0, no modulation == captured static baseline`, () => {
        const hash = render(w, h, undefined, undefined, undefined);
        expect(hash).toBe(fx.static[`${w}x${h}`]);
      });
    }
  });

  // ── (d) Static gate ───────────────────────────────────────────────────────
  describe('(d) static gate: pulsePhase=0 matches baseline', () => {
    const disabled: Record<string, ParamModulation> = {
      pulsePhase: {
        paramKey: 'pulsePhase',
        enabled: false,
        sources: [{ kind: 'lfo', waveform: 'sine', rate: 2, phase: 0 }],
        depths: [0.5],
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

  // ── (b) Preset == manual injection ────────────────────────────────────────
  describe('(b) default preset == manual pulsePhase injection (byte-exact)', () => {
    const preset = halftone.defaultModulations!;
    for (const [w, h] of SIZES) {
      for (const f of fx.driftFrameIndices) {
        it(`${w}×${h} frame ${f}: preset-resolved == manual injection`, () => {
          const timeSec = timeSecForFrame(f, FPS);
          const src = preset.pulsePhase.sources[0];
          const depth = preset.pulsePhase.depths[0];
          const manualPulsePhase = depth * evalSource(src, timeSec, T);

          const manual = render(w, h, { pulsePhase: manualPulsePhase }, f, undefined);
          const presetResolved = render(w, h, { pulsePhase: 0 }, f, preset);
          expect(presetResolved).toBe(manual);
        });
      }
    }

    it('pulse actually modulates: two phases differ', () => {
      const f0 = render(400, 400, { pulsePhase: 0 }, fx.driftFrameIndices[1], preset);
      const f2 = render(400, 400, { pulsePhase: 0 }, fx.driftFrameIndices[3], preset);
      expect(f0).not.toBe(f2);
    });
  });

  // ── Pattern Granularity Refactor (pgen#2097, halftone = B-lin) ─────────────────
  // halftone gains a dedicated `granularity` slider (default 1) that replaces
  // the former global `options.zoom`. Default 1 must render byte-identically to
  // the captured zoom=1 baseline; a non-default value must change the output.
  describe('granularity (#2097 — B-lin dedicated slider)', () => {
    it('exposes a granularity slider: default 1, range 0.2–5, granularity flag set', () => {
      const def = (halftone.paramDefs ?? []).find((p) => p.key === 'granularity');
      expect(def?.type).toBe('slider');
      expect(def?.type === 'slider' && def.defaultValue).toBe(1);
      expect(def?.type === 'slider' && def.min).toBe(0.2);
      expect(def?.type === 'slider' && def.max).toBe(5);
      // The M1 flag marks the zoom-knob identity. Granularity now seed-randomizes
      // like any slider (pgen#3474), so the default render draws it from the seed
      // rather than pinning to 1 — see the seed-drawn parity check below.
      expect(def?.type === 'slider' && (def as { granularity?: boolean }).granularity).toBe(true);
    });

    for (const [w, h] of SIZES) {
      it(`${w}×${h}: seed-drawn granularity == captured static baseline`, () => {
        // pgen#3474: the default (params absent) render draws granularity from the
        // seed, so it equals a render pinned to that seed-drawn value — and that
        // default render is exactly what the static baseline captures.
        const g = getEffectiveParams(SEED, halftone.paramDefs ?? [], createRandom).granularity;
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
      const mk = (granularity: number, dotSpacing?: number) =>
        halftone.gpu!.buildUniforms!({
          width: 400, height: 400, rand: () => 0, colorScheme: SCHEME,
          params: { granularity, ...(dotSpacing === undefined ? {} : { dotSpacing }) },
        });
      const base = mk(1);
      const g2 = mk(2);
      const spaced = mk(1, 12);
      // dotSpacing / granularity  →  halves at granularity=2
      expect(g2.u_dotSpacing as number).toBeCloseTo((base.u_dotSpacing as number) / 2, 6);
      // 0.004 * granularity  →  doubles at granularity=2
      expect(g2.u_noiseScale as number).toBeCloseTo((base.u_noiseScale as number) * 2, 6);
      // Resolved static structural params seed the shared CPU/GPU geometry.
      // Granularity is deliberately absent from that seed because it can be
      // smoothly modulated; zoom breathing must not make orientation flicker.
      expect(base.u_channelAngles).toHaveLength(3);
      expect(base.u_noiseOffset).toHaveLength(2);
      expect(g2.u_channelAngles).toEqual(base.u_channelAngles);
      expect(g2.u_noiseOffset).toEqual(base.u_noiseOffset);
      expect(spaced.u_channelAngles).not.toEqual(base.u_channelAngles);
      expect(spaced.u_noiseOffset).not.toEqual(base.u_noiseOffset);
    });
  });

  describe('browser-compat CPU fallback coverage (#3753)', () => {
    it('paints non-black pixels at the failing viewer canvas shape', () => {
      expect(
        countBrowserProbeNonBlackPixels(1200, 638, 'compat-smoke', COLOR_SCHEMES[0]),
      ).toBeGreaterThan(0);
    });
  });

  // ── pgen#5717: the CPU-fallback lane as the VIEWER actually drives it ─────────
  //
  // The pgen#3753 check above renders halftone with `params: undefined`, which is
  // NOT what the viewer's CPU lane sends. For a pattern with a `gpu` module the
  // viewer pre-resolves the seed-randomized STATIC params and passes them as
  // overrides (`resolveCpuLaneParams` → `computeSeedRandomizedParams`), then
  // the default `pulsePhase` LFO scales every dot radius per frame. At the
  // `compat-smoke` seed that resolves to a dense lattice (granularity 4.3) and
  // a faint ink (inkOpacity 0.15), so "the canvas is black" was a live
  // hypothesis for the pgen#5704 browser-compat failure. It is false: the
  // generator paints visible pixels at the failing 1200x558 shape for every
  // built-in scheme, at both extremes of the pulse.
  describe('viewer CPU-lane fallback at the browser-compat shape (#5717)', () => {
    const W = 1200;
    const H = 558;
    const SLUG = 'compat-smoke';
    const defs = halftone.paramDefs ?? [];
    const preset = halftone.defaultModulations!;
    const fps = halftone.animatable?.defaultFps ?? 30;
    const durationSec = (halftone.animatable?.defaultDurationMs ?? 4000) / 1000;
    const frameCount = Math.round(fps * durationSec);

    /** The exact param map the viewer's CPU worker lane feeds `generate()`. */
    const cpuLaneParams = (frameIndex: number): Record<string, number> => {
      const display = getEffectiveParams(
        hashString(SLUG),
        defs,
        createRandom,
        getStaticParamKeys(defs),
      );
      return resolveModulatedParams({
        baseParams: display,
        modulations: preset,
        paramDefs: defs,
        center: display,
        timeSec: timeSecForFrame(frameIndex, fps),
        durationSec,
      });
    };

    const nonBlackAt = (scheme: ColorScheme, frameIndex: number): number => {
      const canvas = createCanvas(W, H);
      const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
      halftone.generate(ctx, {
        width: W,
        height: H,
        rand: createRandom(hashString(SLUG)),
        colorScheme: scheme,
        params: cpuLaneParams(frameIndex),
        frameIndex,
        timeSec: timeSecForFrame(frameIndex, fps),
      });
      const sw = Math.min(W, 160);
      const sh = Math.min(H, 160);
      const sample = createCanvas(sw, sh);
      const sctx = sample.getContext('2d');
      sctx.drawImage(canvas, 0, 0, W, H, 0, 0, sw, sh);
      const data = sctx.getImageData(0, 0, sw, sh).data;
      let nonBlack = 0;
      for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3] ?? 0;
        if (a > 0 && ((data[i] ?? 0) !== 0 || (data[i + 1] ?? 0) !== 0 || (data[i + 2] ?? 0) !== 0)) {
          nonBlack += 1;
        }
      }
      return nonBlack;
    };

    // The pulse shrinks every dot radius by `1 + pulsePhase`, so the frame with
    // the most negative pulsePhase is the worst case for visibility. Locate the
    // extremes from the preset rather than hard-coding frame numbers, which
    // would silently stop testing the extreme if the LFO rate ever changes.
    const phases = Array.from({ length: frameCount }, (_, f) => ({
      frame: f,
      pulsePhase: cpuLaneParams(f).pulsePhase ?? 0,
    }));
    const dimmestFrame = phases.reduce((a, b) => (b.pulsePhase < a.pulsePhase ? b : a)).frame;
    const brightestFrame = phases.reduce((a, b) => (b.pulsePhase > a.pulsePhase ? b : a)).frame;

    it('drives a real pulse range across the loop (the extremes are distinct)', () => {
      const lo = phases[dimmestFrame]!.pulsePhase;
      const hi = phases[brightestFrame]!.pulsePhase;
      expect(lo).toBeLessThan(0);
      expect(hi).toBeGreaterThan(0);
      expect(hi - lo).toBeGreaterThan(0.5);
    });

    // One case per scheme (pgen#6514): the single 78-render loop outgrew its 120 s
    // bound on a 4-vCPU host once the scheme list reached 39. pgen#5892 dropped the
    // Canvas2D density cap, so `compat-smoke`'s dense lattice (granularity 4.3)
    // renders the full 1200x558 dense pixel path — roughly 1-2s/render — and
    // each case renders both pulse extremes under the suite's default bound.
    const pulseExtremes = [dimmestFrame, brightestFrame];
    const visibilityCases = COLOR_SCHEMES.map((scheme) => [scheme.id, scheme] as const);

    it('gives every built-in scheme its own case at both pulse extremes', () => {
      expect(new Set(visibilityCases.map(([id]) => id)).size).toBe(COLOR_SCHEMES.length);
      expect(new Set(pulseExtremes).size).toBe(2);
    });

    it.each(visibilityCases)(
      'paints visible pixels for scheme %s at both pulse extremes',
      (_id, scheme) => {
        const blank = pulseExtremes
          .filter((frame) => nonBlackAt(scheme, frame) === 0)
          .map((frame) => `${scheme.id}@frame${frame}`);
        expect(blank).toEqual([]);
      },
    );
  });
});
