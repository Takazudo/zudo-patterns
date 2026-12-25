/**
 * strand-runner-halo.ts — a traveling glow halo running along interlaced
 * strands (animated GLSL pattern).
 *
 * Knots, Braids & Interlace +8 (animated), batch basic-158, epic pgen#2956 / pgen#2968.
 *
 * Strand lanes run vertically with an over/under weave shift; a bright halo
 * pulse travels along each lane, offset per lane, driven by the modulatable
 * `strandRunnerPhase` param. NO time math in the shader — phase is host-resolved.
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

const PATTERN_NAME = 'strand-runner-halo';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
const BASE_CELL = 56;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'strandRunnerPhase',
    label: 'Halo Run',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'strandCount',
    label: 'Strand Count',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'haloGain',
    label: 'Halo Gain',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.7,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  strandRunnerPhase: {
    paramKey: 'strandRunnerPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — strand bands cycle through palette[0..7]
export const strandRunnerHalo: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Strand Runner Halo',
  description: 'A traveling glow halo running along interlaced strands — minimal GPU cost',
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
    loadFragSource: () => import('./strand-runner-halo.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const strandRunnerPhase = getParam(options, paramDefs, 'strandRunnerPhase');
      const strandCount = getParam(options, paramDefs, 'strandCount');
      const haloGain = getParam(options, paramDefs, 'haloGain');
      return {
        u_strandRunnerPhase: strandRunnerPhase,
        u_cellScale: BASE_CELL * granularity,
        u_strandCount: strandCount,
        u_haloGain: haloGain,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellScale = BASE_CELL * granularity;
    const strandRunnerPhase = getParam(options, paramDefs, 'strandRunnerPhase');
    const strandCount = getParam(options, paramDefs, 'strandCount');
    const haloGain = getParam(options, paramDefs, 'haloGain');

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

        const lane = Math.floor(ux * strandCount);
        const weave = uy + 0.25 * Math.sin(lane * 1.7);
        const band = lane + weave;

        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const runnerRaw = weave - strandRunnerPhase + lane * 0.13;
        const runner = runnerRaw - Math.floor(runnerRaw);
        const s0 = smoothstep(0, 0.15, runner);
        const s1 = 1 - smoothstep(0.15, 0.4, runner);
        const halo = s0 * s1;
        const shade =
          (1 - haloGain * 0.3) + ((1 + haloGain * 0.4) - (1 - haloGain * 0.3)) * halo;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = clamp255(cr * shade);
        data[idx + 1] = clamp255(cg * shade);
        data[idx + 2] = clamp255(cb * shade);
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

void TWO_PI;
