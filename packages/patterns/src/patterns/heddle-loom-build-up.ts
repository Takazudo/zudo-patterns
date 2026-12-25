/**
 * heddle-loom-build-up.ts — cloth woven row-by-row on a loom (animated)
 *
 * Structure (epic pgen#2956), sub pgen#2970 — family textiles-weaves.
 *
 * Simulates weaving in progress: below the build line the fabric is fully woven
 * (over/under plain weave); above it only the bare warp threads are strung. The
 * `buildUp` phase raises the build line from bottom to top. Phase is host-
 * resolved per frame — NO time math in the shader.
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

const PATTERN_NAME = 'heddle-loom-build-up';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'buildUp',
    label: 'Build Up',
    min: 0,
    max: 1,
    step: 0.001,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'weaveCells',
    label: 'Weave Cells',
    min: 4,
    max: 32,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'warpWidth',
    label: 'Warp Width',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.3,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  buildUp: {
    paramKey: 'buildUp',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — woven cloth + warp cycle through palette[0..7]
export const heddleLoomBuildUp: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Heddle Loom Build Up',
  description: 'Cloth woven row-by-row up a loom, bare warp above the build line',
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
    loadFragSource: () => import('./heddle-loom-build-up.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const buildUp = getParam(options, paramDefs, 'buildUp');
      const weaveCells = getParam(options, paramDefs, 'weaveCells');
      const warpWidth = getParam(options, paramDefs, 'warpWidth');
      return {
        u_cells: weaveCells * granularity,
        u_buildUp: buildUp,
        u_warpWidth: warpWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cells = getParam(options, paramDefs, 'weaveCells') * granularity;
    const buildUp = getParam(options, paramDefs, 'buildUp');
    const warpWidth = getParam(options, paramDefs, 'warpWidth');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = y / shortEdge;
      // Build line rises from the bottom (v=1) toward the top (v=0).
      const woven = v > 1 - buildUp ? 1 : 0;
      for (let x = 0; x < width; x++) {
        const u = x / shortEdge;

        const cx = Math.floor(u * cells);
        const cy = Math.floor(v * cells);
        const over = ((cx + cy) % 2 + 2) % 2;
        const wovenBucket = over === 0 ? 1 : 2;

        // Bare warp: vertical threads centered in each cell column.
        const fu = u * cells - cx;
        const onWarp = Math.abs(fu - 0.5) < warpWidth * 0.5 ? 1 : 0;
        const warpBucket = onWarp === 1 ? 3 : 0;

        const bucket = woven === 1 ? wovenBucket : warpBucket;

        const [cr, cg, cb] = colors[bucket % PALETTE_SIZE];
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
