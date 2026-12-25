/**
 * ribbon-coil-shimmer.ts — twisting ribbons whose coil ripples with a traveling
 * shimmer (animated GLSL pattern).
 *
 * Knots, Braids & Interlace +8 (animated), batch basic-158, epic pgen#2956 / pgen#2968.
 *
 * Lays out diagonal ribbon bands; each ribbon twists (coils) along its length,
 * and a shimmer ripple travels along the coil driven by the modulatable
 * `ribbonCoilPhase` param. NO time math in the shader — phase is host-resolved
 * per frame.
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

const PATTERN_NAME = 'ribbon-coil-shimmer';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
const BASE_CELL = 54;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ribbonCoilPhase',
    label: 'Coil Ripple',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'ribbons',
    label: 'Ribbon Count',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'coilTwist',
    label: 'Coil Twist',
    min: 0,
    max: 3,
    step: 0.05,
    defaultValue: 1.0,
  },
  {
    type: 'slider',
    key: 'shimmerGain',
    label: 'Shimmer Gain',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  ribbonCoilPhase: {
    paramKey: 'ribbonCoilPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full ripple per loop → seamless coil shimmer
  },
};

// scheme-mode: indexed — ribbon bands cycle through palette[0..7]
export const ribbonCoilShimmer: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Ribbon Coil Shimmer',
  description: 'Twisting ribbons rippling with a traveling shimmer — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./ribbon-coil-shimmer.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const ribbonCoilPhase = getParam(options, paramDefs, 'ribbonCoilPhase');
      const ribbons = getParam(options, paramDefs, 'ribbons');
      const coilTwist = getParam(options, paramDefs, 'coilTwist');
      const shimmerGain = getParam(options, paramDefs, 'shimmerGain');
      return {
        u_ribbonCoilPhase: ribbonCoilPhase,
        u_cellScale: BASE_CELL * granularity,
        u_ribbons: ribbons,
        u_coilTwist: coilTwist,
        u_shimmerGain: shimmerGain,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellScale = BASE_CELL * granularity;
    const ribbonCoilPhase = getParam(options, paramDefs, 'ribbonCoilPhase');
    const ribbons = getParam(options, paramDefs, 'ribbons');
    const coilTwist = getParam(options, paramDefs, 'coilTwist');
    const shimmerGain = getParam(options, paramDefs, 'shimmerGain');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = y / cellScale;
      for (let x = 0; x < width; x++) {
        const ux = x / cellScale;

        // Diagonal ribbon coordinate; the coil twists along the ribbon length.
        const diag = ux + uy;
        const ribbon = Math.floor(diag * ribbons * 0.25);
        const coil = coilTwist * Math.sin((ux - uy) * TWO_PI);
        const band = ribbon + diag + coil;

        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Shimmer ripple travels along the coil with the phase.
        const shimmer = 0.5 + 0.5 * Math.sin((diag - ribbonCoilPhase) * TWO_PI);
        const shade = (1 - shimmerGain * 0.4) + shimmerGain * 0.4 * shimmer * 2;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = clamp255(cr * shade);
        data[idx + 1] = clamp255(cg * shade);
        data[idx + 2] = clamp255(cb * shade);
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}
