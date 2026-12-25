/**
 * warp-shimmer-sweep-sheen.ts — twill fabric with a diagonal shimmer sweep
 *
 * Structure (epic pgen#2956), sub pgen#2970 — family textiles-weaves.
 *
 * Diagonal twill bands (warp threads stepping over weft) get a moving sheen
 * highlight that sweeps diagonally across the fabric. The `shimmerSweep` phase
 * is host-resolved per frame — NO time math in the shader.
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

const PATTERN_NAME = 'warp-shimmer-sweep-sheen';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'shimmerSweep',
    label: 'Shimmer Sweep',
    min: 0,
    max: 1,
    step: 0.001,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'twillBands',
    label: 'Twill Bands',
    min: 4,
    max: 40,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'sheenWidth',
    label: 'Sheen Width',
    min: 0.04,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.15,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  shimmerSweep: {
    paramKey: 'shimmerSweep',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — twill bands cycle through palette[0..7]
export const warpShimmerSweepSheen: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Warp Shimmer Sweep Sheen',
  description: 'Diagonal twill with a sheen highlight sweeping across the weave',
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
    loadFragSource: () => import('./warp-shimmer-sweep-sheen.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const shimmerSweep = getParam(options, paramDefs, 'shimmerSweep');
      const twillBands = getParam(options, paramDefs, 'twillBands');
      const sheenWidth = getParam(options, paramDefs, 'sheenWidth');
      return {
        u_bands: twillBands * granularity,
        u_shimmerSweep: shimmerSweep,
        u_sheenWidth: sheenWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const bands = getParam(options, paramDefs, 'twillBands') * granularity;
    const shimmerSweep = getParam(options, paramDefs, 'shimmerSweep');
    const sheenWidth = getParam(options, paramDefs, 'sheenWidth');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = y / shortEdge;
      for (let x = 0; x < width; x++) {
        const u = x / shortEdge;

        // Diagonal twill coordinate.
        const diag = (u + v) * 0.5;
        const band = Math.floor(diag * bands);
        const baseBucket = ((band % 3) + 3) % 3 === 0 ? 1 : 2;

        // Sheen sweeps along the diagonal, wrapping in [0,1).
        const d01 = ((diag % 1) + 1) % 1;
        const ds = Math.abs(d01 - shimmerSweep);
        const dist = Math.min(ds, 1 - ds);
        const lit = dist < sheenWidth ? 1 : 0;

        const bucket = lit === 1 ? 5 : baseBucket;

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
