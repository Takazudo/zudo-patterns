/**
 * lattice-shimmer-drift.ts — diagonal lattice whose bands shimmer-drift (animated)
 *
 * GLSL Animated Patterns epic pgen#2934, batch-144 grids-lattices.
 *
 * A square lattice is sheared into diagonal bands (x + y*skew). A host-resolved
 * `driftPhase` slides the diagonal coordinate so colour bands shimmer across the
 * lattice in a seamless loop. NO time math in the shader — `driftPhase` is
 * resolved per frame host-side. Integer floor-bucket math keeps the static
 * (neutral phase) output byte-stable CPU↔GPU.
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

const PATTERN_NAME = 'lattice-shimmer-drift';

const PALETTE_SIZE = 8;
const BASE_CELLS = 16;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -16,
    max: 16,
    step: 0.01,
    defaultValue: 0,
  },
  // Diagonal skew (cells of x-shear per row). Structural, no motion.
  {
    type: 'slider',
    key: 'skew',
    label: 'Skew',
    min: 0,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [8], // one PALETTE_SIZE-band cycle per loop → seamless shimmer
  },
};

// scheme-mode: indexed — diagonal bands cycle through palette[0..7]
export const latticeShimmerDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Lattice Shimmer Drift',
  description: 'Diagonal lattice whose colour bands shimmer-drift — minimal GPU cost',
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
    loadFragSource: () => import('./lattice-shimmer-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const skew = getParam(options, paramDefs, 'skew');

      const u_cellCount = Math.fround(BASE_CELLS * granularity);
      const u_driftPhase = Math.fround(driftPhase);
      const u_skew = Math.fround(skew);

      return {
        u_cellCount,
        u_driftPhase,
        u_skew,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const driftPhase = getParam(options, paramDefs, 'driftPhase');
    const skew = getParam(options, paramDefs, 'skew');

    const cellCount = Math.fround(BASE_CELLS * granularity);
    const phase = Math.fround(driftPhase);
    const sk = Math.fround(skew);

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

        const diag = gix + giy * sk + phase;
        const band = Math.floor(diag);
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
