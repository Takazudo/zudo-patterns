/**
 * deco-fan-sweep — Art-Deco radial fan whose wedges light up as a sweep phase
 * rotates around the center (animated GLSL pattern).
 *
 * Art Movements & Retro family, batch basic-190 (epic pgen#2960).
 *
 * Concentric Art-Deco fan: the plane is split into angular wedges and radial
 * rings. A host-resolved `sweepPhase` rotates a brightness front around the
 * fan so successive wedges flare like a deco searchlight. The shader contains
 * NO time math.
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

const PATTERN_NAME = 'deco-fan-sweep';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved sweep rotation (radians). Default 0 = static.
  {
    type: 'slider',
    key: 'sweepPhase',
    label: 'Sweep Phase',
    min: -6.2832,
    max: 6.2832,
    step: 0.01,
    defaultValue: 0,
  },
  // Number of angular wedges. Default 16. Folded by granularity.
  {
    type: 'slider',
    key: 'wedges',
    label: 'Wedges',
    min: 4,
    max: 48,
    step: 1,
    defaultValue: 16,
  },
  // Number of concentric radial rings. Default 5.
  {
    type: 'slider',
    key: 'rings',
    label: 'Rings',
    min: 1,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps sweepPhase over one full revolution (2π) per 4s
 * loop. Integer rate + 2π depth → the sweep returns to its start at the seam
 * (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  sweepPhase: {
    paramKey: 'sweepPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [2 * Math.PI],
  },
};

// scheme-mode: indexed — wedges cycle through palette[0..7]
export const decoFanSweep: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Deco Fan Sweep',
  description: 'Art-Deco radial fan with a brightness sweep rotating around the center',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': polar mapping + atan + a couple of arith ops, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./deco-fan-sweep.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const sweepPhase = getParam(options, paramDefs, 'sweepPhase');
      const wedges = getParam(options, paramDefs, 'wedges');
      const rings = getParam(options, paramDefs, 'rings');

      // Granularity folds into the ring count (more rings = busier).
      return {
        u_wedges: wedges,
        u_rings: rings * granularity,
        u_sweepPhase: sweepPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const sweepPhase = getParam(options, paramDefs, 'sweepPhase');
    const wedges = getParam(options, paramDefs, 'wedges');
    const rings = getParam(options, paramDefs, 'rings') * granularity;

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;

        const radius = Math.sqrt(px * px + py * py);
        const angle = Math.atan2(py, px);
        const ang01 = angle / TWO_PI + 0.5;

        // Wedge + ring integer indices.
        const wedge = Math.floor(ang01 * wedges);
        const ring = Math.floor(radius * rings);

        const bucketRaw = wedge + ring;
        const bucket = (((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE);

        // Sweep brightness: a front rotating around the fan. cos in [-1,1]→[0,1].
        const sweepPos = ang01 * TWO_PI - sweepPhase;
        const sweepRaw = 0.5 + 0.5 * Math.cos(sweepPos);
        // Hard 3-level bucket for byte-stability (no smoothstep in static path).
        const level = Math.min(2, Math.floor(sweepRaw * 3));
        const dark = 0.45 + 0.275 * level; // {0.45,0.725,1.0}

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr * dark;
        data[idx + 1] = cg * dark;
        data[idx + 2] = cb * dark;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
