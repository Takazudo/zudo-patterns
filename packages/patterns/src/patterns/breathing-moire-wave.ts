/**
 * breathing-moire-wave.ts — breathing moiré interference (animated GLSL twin)
 *
 * Optical Illusions family, batch basic-172 (epic pgen#2958, sub pgen#2984).
 *
 * Two concentric ring wave fields offset from each other by a small frequency
 * delta interfere to produce moiré fringes. A host-resolved `breathePhase`
 * shifts the relative offset, so the moiré fringes appear to expand and contract
 * (breathe). NO time math in the shader — `breathePhase` is host-resolved.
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

const PATTERN_NAME = 'breathing-moire-wave';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'breathePhase',
    label: 'Breathe Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'frequency',
    label: 'Ring Frequency',
    min: 4,
    max: 60,
    step: 0.5,
    defaultValue: 24,
  },
  {
    type: 'slider',
    key: 'beat',
    label: 'Beat Offset',
    min: 0.02,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.08,
  },
  granularityParam(),
];

/** Sine LFO grows/shrinks breathePhase so the moiré fringes pulse in and out. */
const defaultModulations: Record<string, ParamModulation> = {
  breathePhase: {
    paramKey: 'breathePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — interference bands cycle through palette[0..7]
export const breathingMoireWave: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Breathing Moiré Wave',
  description: 'Two interfering radial wave fields whose moiré fringes expand and contract',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': two sin + a few arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./breathing-moire-wave.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const breathePhase = getParam(options, paramDefs, 'breathePhase');
      const frequency = getParam(options, paramDefs, 'frequency');
      const beat = getParam(options, paramDefs, 'beat');
      return {
        u_breathePhase: breathePhase,
        u_frequency: frequency * granularity, // frequency + granularity folded
        u_beat: beat,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const breathePhase = getParam(options, paramDefs, 'breathePhase');
    const frequency = getParam(options, paramDefs, 'frequency') * granularity;
    const beat = getParam(options, paramDefs, 'beat');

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

        // Two ring fields with a slight frequency beat; breathePhase shifts one.
        const w1 = Math.sin(rm * frequency * TWO_PI);
        const w2 = Math.sin(rm * frequency * (1 + beat) * TWO_PI + breathePhase * TWO_PI);
        // Product gives the moiré envelope; map to a palette band.
        const moire = (w1 * w2 * 0.5 + 0.5) * PALETTE_SIZE;

        const bucketRaw = Math.floor(moire);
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
