/**
 * leopard-coat-shimmer.ts — a leopard coat whose rosettes shimmer (animated GLSL).
 *
 * GLSL Animated Patterns — nature-animal batch basic-170.
 *
 * A lattice of rosettes (each a broken ring annulus around a cell center). A
 * modulatable `shimmerPhase` rotates the palette band selected per rosette so a
 * wave of colour sweeps across the coat — a shimmer, not motion of the spots
 * themselves. A per-cell hash both seeds the band and breaks the ring into the
 * characteristic leopard rosette arcs. NO time math — `shimmerPhase` is
 * host-resolved per frame.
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

const PATTERN_NAME = 'leopard-coat-shimmer';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Shimmer phase (radians) — rotates the per-rosette palette band. Default 0.
  {
    type: 'slider',
    key: 'shimmerPhase',
    label: 'Shimmer Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Rosettes across the short edge.
  {
    type: 'slider',
    key: 'cells',
    label: 'Cells',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  // Rosette outer radius (fraction of a cell).
  {
    type: 'slider',
    key: 'rosette',
    label: 'Rosette Radius',
    min: 0.2,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.38,
  },
  // Ring thickness (fraction of a cell).
  {
    type: 'slider',
    key: 'ringWidth',
    label: 'Ring Width',
    min: 0.04,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.1,
  },
  // Number of arc breaks per rosette (the rosette "petals").
  {
    type: 'slider',
    key: 'arcBreaks',
    label: 'Arc Breaks',
    min: 2,
    max: 9,
    step: 1,
    defaultValue: 4,
  },
  // B-type granularity — folds into the cell count.
  granularityParam(),
];

/**
 * Sawtooth LFO ramps shimmerPhase across one full palette rotation per 4s loop,
 * so the colour wave sweeps the coat once and returns seamlessly.
 */
const defaultModulations: Record<string, ParamModulation> = {
  shimmerPhase: {
    paramKey: 'shimmerPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: indexed — rosettes cycle through palette[0..7]
export const leopardCoatShimmer: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Leopard Coat Shimmer',
  description: 'A leopard coat whose rosettes shimmer with a sweeping colour wave — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one sqrt + atan + a few arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./leopard-coat-shimmer.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const shimmerPhase = getParam(options, paramDefs, 'shimmerPhase');
      const cells = getParam(options, paramDefs, 'cells');
      const rosette = getParam(options, paramDefs, 'rosette');
      const ringWidth = getParam(options, paramDefs, 'ringWidth');
      const arcBreaks = getParam(options, paramDefs, 'arcBreaks');

      return {
        u_cells: Math.fround(cells * granularity), // granularity folded here
        u_shimmerPhase: shimmerPhase,
        u_rosette: rosette,
        u_ringWidth: ringWidth,
        u_arcBreaks: arcBreaks,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cells = Math.fround(getParam(options, paramDefs, 'cells') * granularity);
    const shimmerPhase = getParam(options, paramDefs, 'shimmerPhase');
    const rosette = getParam(options, paramDefs, 'rosette');
    const ringWidth = getParam(options, paramDefs, 'ringWidth');
    const arcBreaks = getParam(options, paramDefs, 'arcBreaks');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    // Shimmer rotates the band selection across the palette.
    const shimmerShift = Math.floor((0.5 + 0.5 * Math.sin(shimmerPhase)) * PALETTE_SIZE);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const gy = (y / shortEdge) * cells;
      const cellY = Math.floor(gy);
      const fy = gy - cellY - 0.5;
      for (let x = 0; x < width; x++) {
        const gx = (x / shortEdge) * cells;
        const cellX = Math.floor(gx);
        const fx = gx - cellX - 0.5;

        const d = Math.sqrt(fx * fx + fy * fy);
        const angle = Math.atan2(fy, fx);
        // Broken ring: visible only on the arc "petals", off in the gaps.
        const arc = Math.cos(angle * arcBreaks);
        const inRing = Math.abs(d - rosette) <= ringWidth && arc > -0.2;

        const cellHash = (cellX * 7 + cellY * 5) % PALETTE_SIZE;
        const bucketRaw = cellHash + shimmerShift;
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const idx = (y * width + x) * 4;
        if (inRing) {
          const [cr, cg, cb] = colors[bucket];
          data[idx] = cr;
          data[idx + 1] = cg;
          data[idx + 2] = cb;
        } else {
          const [br, bg, bb] = colors[0];
          data[idx] = br;
          data[idx + 1] = bg;
          data[idx + 2] = bb;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
