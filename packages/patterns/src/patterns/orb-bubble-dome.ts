/**
 * orb-bubble-dome.ts — translucent soap-bubble domes with iridescent rim
 *
 * GLSL Animated Patterns epic pgen#2637, batch 38 (orbs), sub pgen#2647.
 *
 * A grid of translucent soap-bubble domes shaded analytically (no raymarch):
 * inside each cell's circle z = sqrt(1 - r^2), N = (x, y, z); a dim Lambert
 * interior plus an iridescent rim that brightens toward the edge via a
 * fresnel-ish (1 - z)^p term. The iridescent band shimmers as the modulatable
 * `shimmerPhase` cycles which palette color the rim lands in. Shader has NO
 * time math.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'orb-bubble-dome';

const TWO_PI = Math.PI * 2;

const BASE_CELL = 130;

const LIGHT: [number, number, number] = [
  0.5773502691896258,
  0.5773502691896258,
  0.5773502691896258,
];

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'radius',
    label: 'Dome Radius',
    min: 0.4,
    max: 1,
    step: 0.05,
    defaultValue: 0.85,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────
  // Shimmer phase (radians) cycling the iridescent rim band. Default MUST be 0.
  {
    type: 'slider',
    key: 'shimmerPhase',
    label: 'Shimmer Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders ────────────────────────────────────────────────────
  // Promoted hardcoded visual constants. seedRandomize:false ⇒ 0 PRNG draws, not
  // varied per seed; NOT modulatable (structural — the shimmer motion is carried
  // by shimmerPhase).
  //
  // Fresnel rim falloff exponent — (1 - z)^p. Higher = thinner, sharper rim.
  // Default 3 ≡ old constant.
  {
    type: 'slider',
    key: 'fresnelPower',
    label: 'Rim Sharpness',
    min: 1,
    max: 8,
    step: 0.1,
    defaultValue: 3,
  },
  // Iridescence band frequency across the rim. Default 6 ≡ old constant.
  {
    type: 'slider',
    key: 'iridFreq',
    label: 'Iridescence Frequency',
    min: 1,
    max: 16,
    step: 0.5,
    defaultValue: 6,
  },
  // ── B-type granularity = dome density ─────────────────────────────────────
  granularityParam(),
];

/**
 * A sine LFO at rate=1 sweeps shimmerPhase over one full 2π cycle per 4s loop.
 * Integer rate ⇒ seamless seam.
 */
const defaultModulations: Record<string, ParamModulation> = {
  shimmerPhase: {
    paramKey: 'shimmerPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: indexed — dome interior + iridescent rim map across palette[1..7]
export const orbBubbleDome: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Orb Bubble Dome',
  description: 'Translucent soap-bubble domes with a shimmering iridescent rim',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': per-pixel dome shading (sqrt, pow, sin) with moderate ALU.
  perfScore: {
    reference: { isolated_p75_ms: 6.0, composite_4_p75_ms: 12.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./orb-bubble-dome.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const radius = getParam(options, paramDefs, 'radius');
      const shimmerPhase = getParam(options, paramDefs, 'shimmerPhase');
      const fresnelPower = getParam(options, paramDefs, 'fresnelPower');
      const iridFreq = getParam(options, paramDefs, 'iridFreq');
      return {
        u_cell: BASE_CELL / granularity, // granularity folded here
        u_radius: radius,
        u_shimmerPhase: shimmerPhase,
        u_fresnelPower: fresnelPower,
        u_iridFreq: iridFreq,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = BASE_CELL / granularity;
    const radiusParam = getParam(options, paramDefs, 'radius');
    const shimmerPhase = getParam(options, paramDefs, 'shimmerPhase');
    const fresnelPower = getParam(options, paramDefs, 'fresnelPower');
    const iridFreq = getParam(options, paramDefs, 'iridFreq');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < 8; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const denom = radiusParam * 0.5;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const cellX = Math.floor(x / cell);
        const cellY = Math.floor(y / cell);
        const localX = (x - cellX * cell) / cell;
        const localY = (y - cellY * cell) / cell;
        const relX = (localX - 0.5) / denom;
        const relY = (localY - 0.5) / denom;

        const r2 = relX * relX + relY * relY;

        let r: number;
        let g: number;
        let b: number;
        if (r2 > 1) {
          [r, g, b] = colors[0];
        } else {
          const z = Math.sqrt(Math.max(0, 1 - r2));
          const diff = Math.max(0, relX * LIGHT[0] + relY * LIGHT[1] + z * LIGHT[2]);
          const fres = Math.pow(1 - z, fresnelPower);
          const interior = 0.2 + 0.35 * diff;
          const irid = 0.5 + 0.5 * Math.sin(fres * iridFreq + shimmerPhase);
          const fresClamped = Math.max(0, Math.min(1, fres));
          let v = interior * (1 - fresClamped) + irid * fresClamped;
          v = Math.max(0, Math.min(1, v));
          const bucketF = Math.floor(v * 7);
          const bucket = 1 + Math.max(0, Math.min(6, bucketF));
          [r, g, b] = colors[bucket];
        }

        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
