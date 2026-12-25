/**
 * relief-dunes.ts — ridged-fbm sand dunes as a shaded heightfield (animated)
 *
 * GLSL Animated Patterns epic pgen#2522 / batch 33 (relief heightfields), sub pgen#2642.
 *
 * Height field is ridged fbm — h = 1 - |fbm|, accumulated to give the sharp
 * crests / soft troughs of wind-blown dunes. A central-difference normal is
 * shaded with a fixed light (Lambert + small specular) and tinted by height.
 * Motion is a horizontal drift of the noise domain driven by the modulatable
 * `driftPhase` param (the dune field slides like wind-blown sand). The shader
 * contains NO time math; driftPhase is host-resolved per frame.
 *
 * Note: CPU generate() uses the core Perlin fbm and the GPU uses the lib
 * simplex fbm (DELTA #1 — see lib/noise2d.glsl). Per the authoring guide this
 * is the accepted trade-off for fbm patterns: visual character matches but
 * exact CPU/GPU pixel-equality is not guaranteed. The static branch keeps the
 * same height/normal/shade math on both backends.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  paletteAt,
  hexToRgb,
  createNoise2D,
  createRandom,
  fbm,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'relief-dunes';

const PALETTE_SIZE = 8;

// One spatial period of drift wrap in noise-domain units (sawtooth depth target).
const DRIFT_SPAN = 4.0;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Horizontal drift offset of the noise domain. Default MUST be 0 (static).
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders ────────────────────────────────────────────────────
  // Promoted hardcoded visual constants. All seedRandomize:false (0 PRNG draws,
  // value not varied per seed) and NOT modulatable (structural). These twins do
  // not call randomizeDefaults, so the draw count is naturally zero.
  //
  // Spatial frequency of the dune field. Default 2.6 ≡ old BASE_FREQ. Folded
  // with granularity into u_freq (u_freq = duneScale * granularity).
  {
    type: 'slider',
    key: 'duneScale',
    label: 'Dune Scale',
    min: 0.5,
    max: 8,
    step: 0.1,
    defaultValue: 2.6,
  },
  // fbm octave count — detail of the dune crests. Default 5 ≡ old OCTAVES.
  // step:1 keeps the float32 uniform on an exact integer (floor() parity).
  {
    type: 'slider',
    key: 'duneOctaves',
    label: 'Dune Octaves',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  // Specular highlight strength on the dune crests. Default 0.3 ≡ old constant.
  {
    type: 'slider',
    key: 'specStrength',
    label: 'Specular Strength',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.3,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Default modulation preset — ~4s seamless loop.
 *
 * A sawtooth LFO at rate=1 ramps driftPhase linearly across the loop, scrolling
 * the dune field. Depth = DRIFT_SPAN so one full spatial period passes per loop;
 * integer rate makes the seam invisible (the field wraps cleanly). Sawtooth is
 * the directional-scroll waveform per the authoring guide.
 */
const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [DRIFT_SPAN],
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared heightfield + shading math (mirrors relief-dunes.frag structurally)
// ─────────────────────────────────────────────────────────────────────────────

// Ridged fbm: sharpen the fbm into ridges. h ∈ roughly [0, 1].
function ridged(
  noise: (x: number, y: number) => number,
  x: number,
  y: number,
  octaves: number,
): number {
  const v = fbm(noise, x, y, octaves);
  return 1 - Math.abs(v);
}

const EPS = 0.01;

// Fixed light direction (normalized) — identical CPU/GPU.
const LX = 0.5,
  LY = 0.42,
  LZ = 0.76;

// scheme-mode: indexed — dune height buckets through palette[0..7], shaded.
export const reliefDunes: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Relief Dunes',
  description:
    'Ridged-fbm sand dunes as a shaded heightfield — wind-blown drift',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': ridged fbm (5 octaves) sampled 5× per pixel for the normal.
  perfScore: {
    reference: { isolated_p75_ms: 8.5, composite_4_p75_ms: 16.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./relief-dunes.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const duneScale = getParam(options, paramDefs, 'duneScale');
      const duneOctaves = getParam(options, paramDefs, 'duneOctaves');
      const specStrength = getParam(options, paramDefs, 'specStrength');
      return {
        u_freq: duneScale * granularity, // duneScale + granularity folded here
        u_driftPhase: driftPhase, // already-resolved phase
        u_octaves: duneOctaves,
        u_specStrength: specStrength,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const duneScale = getParam(options, paramDefs, 'duneScale');
    const freq = duneScale * granularity;
    const driftPhase = getParam(options, paramDefs, 'driftPhase');
    const duneOctaves = getParam(options, paramDefs, 'duneOctaves');
    const specStrength = getParam(options, paramDefs, 'specStrength');

    // Fixed seed=0 so the static CPU frame is deterministic. The GPU uses
    // hash22-based gradients (DELTA #1); exact CPU/GPU bytes differ for fbm.
    const noise = createNoise2D(createRandom(0));

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const heightAt = (nx: number, ny: number): number =>
      ridged(noise, (nx + driftPhase) * freq, ny * freq, duneOctaves);

    for (let y = 0; y < height; y++) {
      const ny = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const nx = (x - width / 2) / shortEdge;

        const hL = heightAt(nx - EPS, ny);
        const hR = heightAt(nx + EPS, ny);
        const hD = heightAt(nx, ny - EPS);
        const hU = heightAt(nx, ny + EPS);
        let nX = hL - hR;
        let nY = hD - hU;
        let nZ = 2 * EPS;
        const len = Math.sqrt(nX * nX + nY * nY + nZ * nZ) || 1;
        nX /= len;
        nY /= len;
        nZ /= len;
        const diff = Math.max(0, nX * LX + nY * LY + nZ * LZ);
        const spec = Math.pow(Math.max(0, nZ), 18) * specStrength;
        const lit = Math.min(1, diff + spec);

        const h = heightAt(nx, ny); // ridged ∈ ~[0,1]
        const t = Math.min(1, Math.max(0, h));
        const bucket = Math.min(
          PALETTE_SIZE - 1,
          Math.max(0, Math.floor(t * PALETTE_SIZE)),
        );
        const [r, g, b] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = Math.round(r * lit);
        data[idx + 1] = Math.round(g * lit);
        data[idx + 2] = Math.round(b * lit);
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
