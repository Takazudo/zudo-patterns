/**
 * grid-sweep-band.ts — grid with a highlight band that sweeps across columns (animated)
 *
 * GLSL Animated Patterns epic pgen#2934, batch-144 grids-lattices.
 *
 * A square grid where only a narrow vertical band of columns is lit (palette
 * [1..7]); the rest is the bg-role colour. A host-resolved `sweepPhase` slides
 * the lit band across the columns, wrapping at the right edge, in a seamless
 * loop. NO time math in the shader. The highlight test is an integer band
 * comparison, so the static (neutral phase) output is byte-stable CPU↔GPU.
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

const PATTERN_NAME = 'grid-sweep-band';

const PALETTE_SIZE = 8;
const BASE_CELLS = 16;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'sweepPhase',
    label: 'Sweep Phase',
    min: -64,
    max: 64,
    step: 0.01,
    defaultValue: 0,
  },
  // Highlight band width in columns. Structural, no motion.
  {
    type: 'slider',
    key: 'sweepWidth',
    label: 'Sweep Width',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  sweepPhase: {
    paramKey: 'sweepPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [24], // sweep wraps a whole column count per loop → seamless sweep
  },
};

// scheme-mode: indexed — lit columns use palette[1..7], rest uses palette[0]
export const gridSweepBand: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Grid Sweep Band',
  description: 'Grid with a highlight band sweeping across columns — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple floor/mod ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./grid-sweep-band.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const sweepPhase = getParam(options, paramDefs, 'sweepPhase');
      const sweepWidth = getParam(options, paramDefs, 'sweepWidth');

      const u_cellCount = Math.fround(BASE_CELLS * granularity);
      const u_sweepPhase = Math.fround(sweepPhase);
      const u_sweepWidth = Math.fround(sweepWidth);

      return {
        u_cellCount,
        u_sweepPhase,
        u_sweepWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const sweepPhase = getParam(options, paramDefs, 'sweepPhase');
    const sweepWidth = getParam(options, paramDefs, 'sweepWidth');

    const cellCount = Math.fround(BASE_CELLS * granularity);
    const phase = Math.fround(sweepPhase);
    const sw = Math.fround(sweepWidth);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const cell = shortEdge / Math.max(cellCount, 1);

    // Total columns across the wide edge — same as the .frag.
    const cols = Math.floor(width / cell) + 1;
    const head = Math.floor(((phase % cols) + cols) % cols);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const giy = Math.floor(y / cell);
      for (let x = 0; x < width; x++) {
        const gix = Math.floor(x / cell);

        const dist = (((gix - head) % cols) + cols) % cols;
        const lit = dist < sw;

        let bucket: number;
        if (lit) {
          const baseBand = gix + giy;
          bucket = (((baseBand % (PALETTE_SIZE - 1)) + (PALETTE_SIZE - 1)) % (PALETTE_SIZE - 1)) + 1;
        } else {
          bucket = 0;
        }

        const [cr, cg, cb] = colors[bucket];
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
