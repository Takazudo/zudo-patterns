/**
 * relief-noise-terrain.ts — fbm terrain heightfield shaded by slope (animated).
 *
 * GLSL Animated Patterns epic pgen#2522 / batch 33 (relief heightfields), sub pgen#2642.
 *
 * Height field is plain fbm — rolling terrain. A central-difference normal is
 * computed; the surface is shaded by BOTH a fixed light (Lambert + small
 * specular) AND its slope: flatter regions (normal pointing up) take the lower
 * palette colors, steep slopes take the higher ones, so ridgelines pick up a
 * contrasting tint. Motion is a slow drift of the noise domain driven by the
 * modulatable `driftPhase` param (the terrain slides past). The shader contains
 * NO time math; driftPhase is host-resolved per frame.
 *
 * fbm gradients differ between backends (lib simplex vs CPU Perlin, DELTA #1),
 * so exact CPU/GPU pixel-equality is not guaranteed for this fbm pattern; the
 * static branch keeps the same height/normal/slope/shade math on both.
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

const PATTERN_NAME = 'relief-noise-terrain';

const PALETTE_SIZE = 8;

// One spatial period of drift wrap (sawtooth depth target).
const DRIFT_SPAN = 3.0;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Slow horizontal drift of the terrain domain. Default MUST be 0 (static).
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -6,
    max: 6,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders ────────────────────────────────────────────────────
  // Promoted hardcoded visual constants. All seedRandomize:false (0 PRNG draws,
  // value not varied per seed) and NOT modulatable (structural). These twins do
  // not call randomizeDefaults, so the draw count is naturally zero.
  //
  // Terrain noise scale. Default 2.0 ≡ old BASE_FREQ. Folded with granularity
  // into u_freq (u_freq = terrainScale * granularity).
  {
    type: 'slider',
    key: 'terrainScale',
    label: 'Terrain Scale',
    min: 0.5,
    max: 6,
    step: 0.1,
    defaultValue: 2,
  },
  // fbm octave count — terrain detail. Default 5 ≡ old OCTAVES. step:1 keeps the
  // float32 uniform on an exact integer (fbm floor() parity with the CPU twin).
  {
    type: 'slider',
    key: 'terrainOctaves',
    label: 'Terrain Octaves',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  // Specular highlight strength on the ridgelines. Default 0.25 ≡ old constant.
  {
    type: 'slider',
    key: 'specStrength',
    label: 'Specular Strength',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.25,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Default modulation preset — ~4s seamless loop.
 *
 * A sawtooth LFO at rate=1 ramps driftPhase linearly across the loop, sliding
 * the terrain. Depth = DRIFT_SPAN so one spatial period passes per loop; the
 * integer rate keeps the seam invisible. Sawtooth is the directional-scroll
 * waveform per the authoring guide.
 */
const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [DRIFT_SPAN],
  },
};

const EPS = 0.012;

// Fixed light direction (normalized) — identical CPU/GPU.
const LX = 0.45,
  LY = 0.45,
  LZ = 0.77;

// scheme-mode: indexed — slope selects palette bucket; light scales brightness.
export const reliefNoiseTerrain: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Relief Noise Terrain',
  description: 'FBM terrain heightfield shaded by slope — slow drifting relief',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': fbm (5 octaves) sampled 5× per pixel for the normal.
  perfScore: {
    reference: { isolated_p75_ms: 8.0, composite_4_p75_ms: 15.5 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./relief-noise-terrain.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const terrainScale = getParam(options, paramDefs, 'terrainScale');
      const terrainOctaves = getParam(options, paramDefs, 'terrainOctaves');
      const specStrength = getParam(options, paramDefs, 'specStrength');
      return {
        u_freq: terrainScale * granularity, // terrainScale + granularity folded here
        u_driftPhase: driftPhase, // already-resolved phase
        u_octaves: terrainOctaves,
        u_specStrength: specStrength,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const terrainScale = getParam(options, paramDefs, 'terrainScale');
    const freq = terrainScale * granularity;
    const driftPhase = getParam(options, paramDefs, 'driftPhase');
    const terrainOctaves = getParam(options, paramDefs, 'terrainOctaves');
    const specStrength = getParam(options, paramDefs, 'specStrength');

    // Fixed seed=0 for a deterministic static frame (DELTA #1: GPU uses hash22
    // gradients, so exact CPU/GPU bytes differ for this fbm pattern).
    const noise = createNoise2D(createRandom(0));

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const heightAt = (nx: number, ny: number): number =>
      fbm(noise, (nx + driftPhase) * freq, ny * freq, terrainOctaves);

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
        const spec = Math.pow(Math.max(0, nZ), 20) * specStrength;
        const lit = Math.min(1, 0.2 + diff + spec);

        // Slope = 1 - nZ (0 flat → 1 vertical). Steeper → higher palette bucket.
        const slope = Math.min(1, Math.max(0, 1 - nZ));
        const bucket = Math.min(
          PALETTE_SIZE - 1,
          Math.max(0, Math.floor(slope * PALETTE_SIZE)),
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
