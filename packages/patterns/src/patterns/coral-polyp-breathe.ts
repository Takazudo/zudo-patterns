/**
 * coral-polyp-breathe.ts — a grid of coral polyps gently breathing (animated GLSL).
 *
 * GLSL Animated Patterns — nature-animal batch basic-170.
 *
 * The plane is tiled into a lattice; within each cell the distance to the cell
 * center is bucketed into concentric rings (the polyp's corallite ridges). A
 * modulatable `breathePhase` scales the ring spacing so every polyp expands and
 * contracts in unison, like a reef breathing. Palette band cycles by ring + a
 * per-cell hash offset. NO time math — `breathePhase` is host-resolved.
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

const PATTERN_NAME = 'coral-polyp-breathe';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  {
    type: 'slider',
    key: 'breathePhase',
    label: 'Breathe Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Polyps across the short edge.
  {
    type: 'slider',
    key: 'cells',
    label: 'Cells',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  // Concentric ring count per polyp.
  {
    type: 'slider',
    key: 'rings',
    label: 'Rings',
    min: 2,
    max: 14,
    step: 1,
    defaultValue: 6,
  },
  // Breathing amplitude (fraction the ring spacing dilates).
  {
    type: 'slider',
    key: 'breatheAmp',
    label: 'Breathe Amplitude',
    min: 0,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.25,
  },
  // B-type granularity — folds into the cell count.
  granularityParam(),
];

/**
 * Sine LFO breathes breathePhase over one inhale→exhale cycle per 4s loop; the
 * sine returns to its start at loop end so `loopable: true` holds.
 */
const defaultModulations: Record<string, ParamModulation> = {
  breathePhase: {
    paramKey: 'breathePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — polyp rings cycle through palette[0..7]
export const coralPolypBreathe: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Coral Polyp Breathe',
  description: 'A reef of coral polyps gently breathing in unison — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one sqrt + a couple of arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./coral-polyp-breathe.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const breathePhase = getParam(options, paramDefs, 'breathePhase');
      const cells = getParam(options, paramDefs, 'cells');
      const rings = getParam(options, paramDefs, 'rings');
      const breatheAmp = getParam(options, paramDefs, 'breatheAmp');

      return {
        u_cells: Math.fround(cells * granularity), // granularity folded here
        u_breathePhase: breathePhase,
        u_rings: rings,
        u_breatheAmp: breatheAmp,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cells = Math.fround(getParam(options, paramDefs, 'cells') * granularity);
    const breathePhase = getParam(options, paramDefs, 'breathePhase');
    const rings = getParam(options, paramDefs, 'rings');
    const breatheAmp = getParam(options, paramDefs, 'breatheAmp');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    // Breathing factor: ring spacing dilates/contracts with the phase.
    const breathe = 1 + breatheAmp * Math.sin(breathePhase);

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

        // Distance to the polyp center, in cell units (0..~0.7).
        const d = Math.sqrt(fx * fx + fy * fy);
        // Concentric ring index, breathing in and out.
        const ringF = Math.floor((d / (0.5 * breathe)) * rings);
        // Per-cell hash offset so neighbouring polyps differ in hue.
        const cellHash = (cellX * 7 + cellY * 13) % PALETTE_SIZE;

        const bucketRaw = ringF + cellHash;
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
