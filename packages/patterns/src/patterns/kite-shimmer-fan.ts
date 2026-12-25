/**
 * kite-shimmer-fan.ts — fanning kite-shape shimmer (animated GLSL)
 *
 * Basics Wave 1 epic pgen#2934, batch-146 (triangles-diamonds family).
 *
 * A grid of kite shapes (asymmetric diamonds — wider below their waist) whose
 * palette banding fans out and shimmers as `fanPhase` scrolls. The kite is
 * built from an asymmetric city-block metric (different up/down weight) so the
 * cells read as kites rather than diamonds. Integer floor-bucket math (no
 * sin-hash) keeps CPU↔GPU byte parity robust. NO time math — host-resolved.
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

const PATTERN_NAME = 'kite-shimmer-fan';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'fanPhase',
    label: 'Fan Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // Kite cells across the short edge.
  {
    type: 'slider',
    key: 'cellCount',
    label: 'Cell Count',
    min: 4,
    max: 28,
    step: 1,
    defaultValue: 10,
  },
  // Kite skew — how much the lower half stretches vs the upper (1 = diamond).
  {
    type: 'slider',
    key: 'kiteSkew',
    label: 'Kite Skew',
    min: 1,
    max: 3,
    step: 0.05,
    defaultValue: 1.8,
  },
  // Band shift per inner kite facet (left/right half).
  {
    type: 'slider',
    key: 'fanStep',
    label: 'Fan Step',
    min: 0,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  fanPhase: {
    paramKey: 'fanPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — kite facets cycle through palette[0..7]
export const kiteShimmerFan: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Kite Shimmer Fan',
  description: 'Grid of kite shapes whose colors fan out and shimmer',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.4, composite_4_p75_ms: 0.7 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./kite-shimmer-fan.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const fanPhase = getParam(options, paramDefs, 'fanPhase');
      const cellCount = getParam(options, paramDefs, 'cellCount');
      const kiteSkew = getParam(options, paramDefs, 'kiteSkew');
      const fanStep = getParam(options, paramDefs, 'fanStep');
      return {
        u_cellScale: Math.fround(cellCount / granularity),
        u_fanPhase: fanPhase,
        u_kiteSkew: kiteSkew,
        u_fanStep: fanStep,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const fanPhase = getParam(options, paramDefs, 'fanPhase');
    const cellCount = getParam(options, paramDefs, 'cellCount');
    const kiteSkew = getParam(options, paramDefs, 'kiteSkew');
    const fanStep = getParam(options, paramDefs, 'fanStep');

    const cellScale = Math.fround(cellCount / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = (y / shortEdge) * cellScale;
      for (let x = 0; x < width; x++) {
        const ux = (x / shortEdge) * cellScale;

        const cellX = Math.floor(ux);
        const cellY = Math.floor(uy);
        const lx = ux - cellX - 0.5;
        const ly = uy - cellY - 0.5;

        // Asymmetric (kite) vertical weight: stretch the lower half.
        const wy = ly > 0 ? ly / kiteSkew : ly;
        // Concentric kite ring within the cell + left/right fan facet.
        const ring = Math.floor((Math.abs(lx) + Math.abs(wy)) * 4);
        const facet = lx > 0 ? 1 : 0;

        const band = cellX + cellY + ring + facet * fanStep + fanPhase;
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
