/**
 * risograph-shimmer.ts — shimmering risograph grain layers (animated GLSL pattern)
 *
 * print-halftone-dither family, batch basic-200 (Epic pgen#2960 Wave 6).
 *
 * Two overlaid riso ink layers built from a coarse hashed grain. A
 * host-resolved `shimmerPhase` shifts the grain threshold, making the ink
 * speckle shimmer in and out. NO time math in the shader — `shimmerPhase` is
 * host-resolved per frame. At shimmerPhase=0 (neutral) GPU and CPU outputs
 * match pixel-for-pixel.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'risograph-shimmer';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
const BASE_GRAIN = 8; // base grain cell size in px (folded by granularity)

// Deterministic 2D hash → [0,1). Mirrors hash01() in the .frag exactly.
function hash01(ix: number, iy: number): number {
  const s = Math.sin(ix * 127.1 + iy * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'shimmerPhase',
    label: 'Shimmer Phase',
    min: -TWO_PI,
    max: TWO_PI,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'inkDensity',
    label: 'Ink Density',
    min: 0.1,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.5,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  shimmerPhase: {
    paramKey: 'shimmerPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: indexed — two ink layers use palette[2] and palette[4] over bg.
export const risographShimmer: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Risograph Shimmer',
  description: 'Shimmering two-color risograph grain layers',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': two hash lookups + threshold per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./risograph-shimmer.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const shimmerPhase = getParam(options, paramDefs, 'shimmerPhase');
      const inkDensity = getParam(options, paramDefs, 'inkDensity');
      return {
        u_grain: Math.fround(BASE_GRAIN / granularity),
        u_shimmerPhase: Math.fround(shimmerPhase),
        u_inkDensity: Math.fround(inkDensity),
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const shimmerPhase = getParam(options, paramDefs, 'shimmerPhase');
    const inkDensity = getParam(options, paramDefs, 'inkDensity');
    const grain = BASE_GRAIN / granularity;

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    // Shimmer shifts the ink threshold around inkDensity.
    const thresh = inkDensity + 0.2 * Math.sin(shimmerPhase);
    const inkA = colors[2];
    const inkB = colors[4];
    const bg = colors[0];

    for (let y = 0; y < height; y++) {
      const gy = Math.floor(y / grain);
      for (let x = 0; x < width; x++) {
        const gx = Math.floor(x / grain);

        const a = hash01(gx, gy);
        const b = hash01(gx + 17, gy + 31);

        let cr = bg[0];
        let cg = bg[1];
        let cb = bg[2];
        if (a < thresh) {
          cr = inkA[0];
          cg = inkA[1];
          cb = inkA[2];
        }
        if (b < thresh * 0.6) {
          cr = inkB[0];
          cg = inkB[1];
          cb = inkB[2];
        }

        const idx = (y * width + x) * 4;
        data[idx] = cr;
        data[idx + 1] = cg;
        data[idx + 2] = cb;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
