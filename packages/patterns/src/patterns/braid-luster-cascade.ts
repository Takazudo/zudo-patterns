/**
 * braid-luster-cascade.ts — three-strand braid with a shimmer luster flowing
 * along the braid (animated GLSL pattern).
 *
 * Knots, Braids & Interlace +8 (animated), batch basic-158, epic pgen#2956 / pgen#2968.
 *
 * Maps each pixel to braid units, derives a plaited band coordinate from the
 * strand index plus a vertical run, buckets it into palette bands, and overlays
 * a moving luster highlight. The shimmer travels along the braid via the
 * modulatable `braidLusterPhase` param. The shader contains NO time math —
 * the phase is host-resolved per frame.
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

const PATTERN_NAME = 'braid-luster-cascade';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
const BASE_CELL = 64; // base braid period in px before granularity fold

const paramDefs: ParamDef[] = [
  // ── Motion carrier (modulatable, default 0 = neutral static output) ─────────
  {
    type: 'slider',
    key: 'braidLusterPhase',
    label: 'Luster Flow',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  {
    type: 'slider',
    key: 'strandCount',
    label: 'Strand Count',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'lusterGain',
    label: 'Luster Gain',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
  },
  // ── B-type granularity ─────────────────────────────────────────────────────
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  braidLusterPhase: {
    paramKey: 'braidLusterPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full band per loop → seamless luster cascade
  },
};

// scheme-mode: indexed — braid bands cycle through palette[0..7]
export const braidLusterCascade: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Braid Luster Cascade',
  description: 'Three-strand braid with a shimmer luster flowing along it — minimal GPU cost',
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
    loadFragSource: () => import('./braid-luster-cascade.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const braidLusterPhase = getParam(options, paramDefs, 'braidLusterPhase');
      const strandCount = getParam(options, paramDefs, 'strandCount');
      const lusterGain = getParam(options, paramDefs, 'lusterGain');
      return {
        u_braidLusterPhase: braidLusterPhase,
        u_cellScale: BASE_CELL * granularity,
        u_strandCount: strandCount,
        u_lusterGain: lusterGain,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellScale = BASE_CELL * granularity;
    const braidLusterPhase = getParam(options, paramDefs, 'braidLusterPhase');
    const strandCount = getParam(options, paramDefs, 'strandCount');
    const lusterGain = getParam(options, paramDefs, 'lusterGain');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = y / cellScale;
      for (let x = 0; x < width; x++) {
        const ux = x / cellScale;

        const strand = Math.floor(ux * strandCount);
        const cross = Math.sin((ux + uy) * TWO_PI) * 0.5 + 0.5;
        const band = strand + uy + braidLusterPhase;

        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const luster = 0.5 + 0.5 * Math.sin((uy - braidLusterPhase) * TWO_PI);
        const shade =
          (1 - lusterGain * 0.5) +
          (1 - (1 - lusterGain * 0.5)) * (cross * 0.5 + luster * 0.5);

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr * shade;
        data[idx + 1] = cg * shade;
        data[idx + 2] = cb * shade;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
