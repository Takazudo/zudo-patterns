/**
 * scrolling-grid-march.ts — column-banded grid that marches horizontally (animated)
 *
 * GLSL Animated Patterns epic pgen#2934, batch-144 grids-lattices.
 *
 * A square grid is banded by column index with a per-row tint bias, producing a
 * marching column pattern. A host-resolved `scrollPhase` slides the columns
 * horizontally in a seamless loop. NO time math in the shader. Integer
 * floor-bucket math keeps the static (neutral phase) output byte-stable CPU↔GPU.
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

const PATTERN_NAME = 'scrolling-grid-march';

const PALETTE_SIZE = 8;
const BASE_CELLS = 16;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'scrollPhase',
    label: 'Scroll Phase',
    min: -16,
    max: 16,
    step: 0.01,
    defaultValue: 0,
  },
  // Per-row tint bias (cells of column-shift per row). Structural, no motion.
  {
    type: 'slider',
    key: 'rowBias',
    label: 'Row Bias',
    min: 0,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  scrollPhase: {
    paramKey: 'scrollPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [8], // one PALETTE_SIZE-column cycle per loop → seamless march
  },
};

// scheme-mode: indexed — column bands cycle through palette[0..7]
export const scrollingGridMarch: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Scrolling Grid March',
  description: 'Column-banded grid marching horizontally — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one floor + a couple arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.45, composite_4_p75_ms: 0.85 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./scrolling-grid-march.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const scrollPhase = getParam(options, paramDefs, 'scrollPhase');
      const rowBias = getParam(options, paramDefs, 'rowBias');

      const u_cellCount = Math.fround(BASE_CELLS * granularity);
      const u_scrollPhase = Math.fround(scrollPhase);
      const u_rowBias = Math.fround(rowBias);

      return {
        u_cellCount,
        u_scrollPhase,
        u_rowBias,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const scrollPhase = getParam(options, paramDefs, 'scrollPhase');
    const rowBias = getParam(options, paramDefs, 'rowBias');

    const cellCount = Math.fround(BASE_CELLS * granularity);
    const phase = Math.fround(scrollPhase);
    const rb = Math.fround(rowBias);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const cell = shortEdge / Math.max(cellCount, 1);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const giy = Math.floor(y / cell);
      for (let x = 0; x < width; x++) {
        const gix = Math.floor(x / cell);

        const coord = gix + phase + giy * rb;
        const band = Math.floor(coord);
        const bucket = ((band % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
