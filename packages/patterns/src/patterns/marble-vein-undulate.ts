/**
 * marble-vein-undulate.ts — sine-banded marble with noise-swirled veins (animated).
 *
 * Noise, Flow & Marble batch basic-168 (epic pgen#2957, sub pgen#2979).
 *
 * Classic marble: a sine of the x-coordinate produces vein bands, but the sine
 * phase is perturbed by a value-noise turbulence term so the veins swirl and
 * fold. A modulatable phase param (`swirlPhase`) shifts the turbulence sample so
 * the marble churns. NO time math in the shader — `swirlPhase` is host-resolved.
 *
 * CPU↔GPU parity: the turbulence term uses the value-noise twin and both paths
 * bucket sin(...) with the same hard floor(); byte-match at swirlPhase=0.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';
import { valueNoise2D } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'marble-vein-undulate';
const PALETTE_SIZE = 8;
const TWO_PI = 6.28318530717958647692;
const f = Math.fround;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'swirlPhase',
    label: 'Swirl Phase',
    min: -20,
    max: 20,
    step: 0.01,
    defaultValue: 0,
  },
  // Vein frequency (number of marble bands across the field).
  {
    type: 'slider',
    key: 'veinFreq',
    label: 'Vein Frequency',
    min: 1,
    max: 12,
    step: 0.5,
    defaultValue: 4,
  },
  // Turbulence strength that swirls the veins.
  {
    type: 'slider',
    key: 'turbulence',
    label: 'Turbulence',
    min: 0,
    max: 4,
    step: 0.05,
    defaultValue: 1.6,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  swirlPhase: {
    paramKey: 'swirlPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [4],
  },
};

// scheme-mode: indexed — sine-banded marble value bucketed across palette[0..7].
export const marbleVeinUndulate: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Marble Vein Undulate',
  description:
    'Marbled stone veins that fold and swirl, sine bands warped by turbulent noise as the whole slab slowly churns.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'medium': a couple of value-noise lookups + a sin per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 4.5, composite_4_p75_ms: 9.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./marble-vein-undulate.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const swirlPhase = getParam(options, paramDefs, 'swirlPhase');
      const veinFreq = getParam(options, paramDefs, 'veinFreq');
      const turbulence = getParam(options, paramDefs, 'turbulence');
      return {
        u_freq: f(3.0 * granularity),
        u_swirlPhase: swirlPhase,
        u_veinFreq: veinFreq,
        u_turbulence: turbulence,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const swirlPhase = getParam(options, paramDefs, 'swirlPhase');
    const veinFreq = getParam(options, paramDefs, 'veinFreq');
    const turbulence = getParam(options, paramDefs, 'turbulence');
    const freq = f(3.0 * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const minDim = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = f(y / minDim);
      for (let x = 0; x < width; x++) {
        const ux = f(x / minDim);
        const sx = f(ux * freq);
        const sy = f(uy * freq);

        // Turbulence term: value noise sampled at a swirlPhase-shifted coord.
        const turb = valueNoise2D(f(sx + swirlPhase), sy);

        // Marble: sine of x perturbed by the turbulence. Map [-1,1] → [0,1).
        const veinArg = f(f(sx * veinFreq) + f(turbulence * turb));
        const marble = f(0.5 + 0.5 * f(Math.sin(f(veinArg * TWO_PI))));

        const bandF = Math.floor(f(marble * PALETTE_SIZE));
        const bucket = ((bandF % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
