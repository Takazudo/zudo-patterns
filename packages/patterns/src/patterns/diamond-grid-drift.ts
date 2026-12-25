/**
 * diamond-grid-drift.ts — diagonally drifting diamond grid (animated GLSL)
 *
 * Basics Wave 1 epic pgen#2934, batch-146 (triangles-diamonds family).
 *
 * A diamond lattice where each cell is split into its nearer-corner quadrant
 * (top/right/bottom/left triangle), and the palette band drifts along the grid
 * diagonal driven by `driftPhase`. Integer floor-bucket math (no sin-hash)
 * keeps CPU↔GPU byte parity robust. NO time math — `driftPhase` is host-resolved.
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

const PATTERN_NAME = 'diamond-grid-drift';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // Diamond cells across the short edge.
  {
    type: 'slider',
    key: 'cellCount',
    label: 'Cell Count',
    min: 4,
    max: 28,
    step: 1,
    defaultValue: 11,
  },
  // How strongly the inner-quadrant facet shifts the band.
  {
    type: 'slider',
    key: 'facetStep',
    label: 'Facet Step',
    min: 0,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — diamond facets cycle through palette[0..7]
export const diamondGridDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Diamond Grid Drift',
  description: 'Faceted diamond grid whose colors drift along the diagonal',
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
    loadFragSource: () => import('./diamond-grid-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const cellCount = getParam(options, paramDefs, 'cellCount');
      const facetStep = getParam(options, paramDefs, 'facetStep');
      return {
        u_cellScale: Math.fround(cellCount / granularity),
        u_driftPhase: driftPhase,
        u_facetStep: facetStep,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const driftPhase = getParam(options, paramDefs, 'driftPhase');
    const cellCount = getParam(options, paramDefs, 'cellCount');
    const facetStep = getParam(options, paramDefs, 'facetStep');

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
        // Local coords centered in the cell: [-0.5, 0.5).
        const lx = ux - cellX - 0.5;
        const ly = uy - cellY - 0.5;

        // Inner-quadrant facet: 0=top,1=right,2=bottom,3=left of the diamond.
        let facet: number;
        if (Math.abs(lx) > Math.abs(ly)) {
          facet = lx > 0 ? 1 : 3;
        } else {
          facet = ly > 0 ? 2 : 0;
        }

        const band = cellX + cellY + facet * facetStep + driftPhase;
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
