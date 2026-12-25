/**
 * tile-shimmer-diagonal-sweep.ts — square tile grid with a bright diagonal
 * shimmer band sweeping across it (animated GLSL pattern).
 *
 * Structure +20 epic pgen#2956, batch basic-154 sub pgen#2964 (Bricks, Tiles & Mosaic).
 *
 * Each tile carries a fixed palette base color; a diagonal highlight band,
 * positioned by the modulatable `sweepPhase`, brightens the tiles it crosses so
 * a shimmer appears to travel corner-to-corner. NO time math in the shader.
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

const PATTERN_NAME = 'tile-shimmer-diagonal-sweep';
const PALETTE_SIZE = 8;
const FG_COUNT = PALETTE_SIZE - 1;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'sweepPhase',
    label: 'Sweep Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'tileScale',
    label: 'Tile Count',
    min: 4,
    max: 32,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'shimmerWidth',
    label: 'Shimmer Width',
    min: 0.02,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.15,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 scrolls sweepPhase across exactly one diagonal period
 * per 4s loop — seamless (integer rate, fract wraps at the period boundary).
 */
const defaultModulations: Record<string, ParamModulation> = {
  sweepPhase: {
    paramKey: 'sweepPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — tiles use palette[1..7]; shimmer brightens in place
export const tileShimmerDiagonalSweep: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tile Shimmer Diagonal Sweep',
  description: 'Square tile grid with a bright diagonal shimmer band sweeping across',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./tile-shimmer-diagonal-sweep.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const sweepPhase = getParam(options, paramDefs, 'sweepPhase');
      const tileScale = getParam(options, paramDefs, 'tileScale');
      const shimmerWidth = getParam(options, paramDefs, 'shimmerWidth');
      return {
        u_sweepPhase: sweepPhase,
        u_tileScale: tileScale * granularity,
        u_shimmerWidth: shimmerWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const sweepPhase = getParam(options, paramDefs, 'sweepPhase');
    const tileScale = getParam(options, paramDefs, 'tileScale') * granularity;
    const shimmerWidth = getParam(options, paramDefs, 'shimmerWidth');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const cell = shortEdge / tileScale;
    const gridSpan = tileScale + tileScale;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const row = Math.floor(y / cell);
      for (let x = 0; x < width; x++) {
        const col = Math.floor(x / cell);

        const baseBand = col * 3 + row * 5;
        const baseBucket = (((baseBand % FG_COUNT) + FG_COUNT) % FG_COUNT) + 1;
        const [br, bg, bb] = colors[baseBucket];

        const diag = (col + row) / gridSpan;
        const swept = diag - sweepPhase - Math.floor(diag - sweepPhase);
        // Static branch: hard step inside the band → brighten one notch.
        const lit = swept <= shimmerWidth ? 1 : 0;

        const lr = Math.min(br * 1.8 + 0.15 * 255, 255);
        const lg = Math.min(bg * 1.8 + 0.15 * 255, 255);
        const lb = Math.min(bb * 1.8 + 0.15 * 255, 255);

        const idx = (y * width + x) * 4;
        data[idx] = lit ? lr : br;
        data[idx + 1] = lit ? lg : bg;
        data[idx + 2] = lit ? lb : bb;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
