/**
 * vortex-swirl-twist.ts — twisting vortex spiral illusion (animated GLSL twin)
 *
 * Optical Illusions family, batch basic-172 (epic pgen#2958, sub pgen#2984).
 *
 * Polar mapping where the angular coordinate is twisted by a radius-dependent
 * term, so straight palette bands curl into a logarithmic-looking spiral vortex.
 * A host-resolved `twistPhase` rotates the swirl, making it appear to suck
 * inward endlessly. NO time math in the shader — `twistPhase` is host-resolved.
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

const PATTERN_NAME = 'vortex-swirl-twist';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'twistPhase',
    label: 'Twist Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'twistStrength',
    label: 'Twist Strength',
    min: -12,
    max: 12,
    step: 0.1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'arms',
    label: 'Arms',
    min: 1,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

/** Sawtooth ramp rotates twistPhase one full arm period per 4s loop. */
const defaultModulations: Record<string, ParamModulation> = {
  twistPhase: {
    paramKey: 'twistPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — spiral arms cycle through palette[0..7]
export const vortexSwirlTwist: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Vortex Swirl Twist',
  description: 'Radius-twisted polar bands curling into an endlessly sucking spiral vortex',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one atan + one log + a few arith ops per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./vortex-swirl-twist.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const twistPhase = getParam(options, paramDefs, 'twistPhase');
      const twistStrength = getParam(options, paramDefs, 'twistStrength');
      const arms = getParam(options, paramDefs, 'arms');
      return {
        u_twistPhase: twistPhase,
        u_twistStrength: twistStrength * granularity, // twist + granularity folded
        u_arms: arms,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const twistPhase = getParam(options, paramDefs, 'twistPhase');
    const twistStrength = getParam(options, paramDefs, 'twistStrength') * granularity;
    const arms = getParam(options, paramDefs, 'arms');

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

        const rm = Math.sqrt(px * px + py * py);
        const angle = Math.atan2(py, px);

        // Twist the angle by log(radius): straight arms curl into a spiral.
        const swirl = angle + twistStrength * Math.log(rm + 1);
        const band = (swirl / TWO_PI + twistPhase) * arms;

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
