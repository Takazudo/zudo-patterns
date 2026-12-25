/**
 * harlequin-shimmer-drift.ts — drifting harlequin diamond grid (animated GLSL)
 *
 * Basics Wave 1 epic pgen#2934, batch-146 (triangles-diamonds family).
 *
 * A classic harlequin lattice: |x|+|y| city-block coords floored into diamond
 * cells. Each diamond's palette band scrolls with `driftPhase`, producing a
 * shimmering argyle drift. Integer floor-bucket math (no sin-hash) keeps
 * CPU↔GPU byte parity robust. NO time math — `driftPhase` is host-resolved.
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

const PATTERN_NAME = 'harlequin-shimmer-drift';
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
  // Diamonds across the short edge.
  {
    type: 'slider',
    key: 'cellCount',
    label: 'Cell Count',
    min: 4,
    max: 28,
    step: 1,
    defaultValue: 10,
  },
  // Aspect ratio of the diamonds (taller vs squat).
  {
    type: 'slider',
    key: 'aspect',
    label: 'Aspect',
    min: 0.5,
    max: 2,
    step: 0.05,
    defaultValue: 1,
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

// scheme-mode: indexed — diamond bands cycle through palette[0..7]
export const harlequinShimmerDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Harlequin Shimmer Drift',
  description: 'Harlequin diamond lattice whose colors shimmer and drift in bands',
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
    loadFragSource: () => import('./harlequin-shimmer-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const cellCount = getParam(options, paramDefs, 'cellCount');
      const aspect = getParam(options, paramDefs, 'aspect');
      return {
        u_cellScale: Math.fround(cellCount / granularity),
        u_driftPhase: driftPhase,
        u_aspect: aspect,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const driftPhase = getParam(options, paramDefs, 'driftPhase');
    const cellCount = getParam(options, paramDefs, 'cellCount');
    const aspect = getParam(options, paramDefs, 'aspect');

    const cellScale = Math.fround(cellCount / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = (y / shortEdge) * cellScale * aspect;
      for (let x = 0; x < width; x++) {
        const ux = (x / shortEdge) * cellScale;

        // Rotate the grid 45° via diamond coords: diagonal lattice indices.
        const du = ux + uy;
        const dv = ux - uy;
        const cellU = Math.floor(du);
        const cellV = Math.floor(dv);

        const band = cellU + cellV + driftPhase;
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
