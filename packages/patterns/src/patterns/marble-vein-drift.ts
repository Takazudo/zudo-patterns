/**
 * marble-vein-drift.ts — flowing marble veins (animated GLSL pattern)
 *
 * GLSL Animated Patterns epic pgen#2960, batch-198 (stone-crystal-glass).
 *
 * Builds a smooth marble-vein field by summing two sine ridges of the centered
 * coordinate and folding the result into palette bands. A host-resolved phase
 * (`veinPhase`) translates the field longitudinally so the veins drift like
 * molten stone. The shader contains NO time math — `veinPhase` is host-resolved
 * per frame.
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

const PATTERN_NAME = 'marble-vein-drift';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Motion carrier — host runs resolveModulatedParams BEFORE buildUniforms /
  // generate(), so this already holds the per-frame value. NO time math in the
  // shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'veinPhase',
    label: 'Vein Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable).
  // Vein band frequency. Default 4 ≡ old constant.
  {
    type: 'slider',
    key: 'veinFrequency',
    label: 'Vein Frequency',
    min: 1,
    max: 12,
    step: 1,
    defaultValue: 4,
  },
  // Cross-warp amount — how much the second ridge bends the first. Default 0.6.
  {
    type: 'slider',
    key: 'warpAmount',
    label: 'Warp Amount',
    min: 0,
    max: 2,
    step: 0.05,
    defaultValue: 0.6,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  veinPhase: {
    paramKey: 'veinPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full band per loop → seamless drift
  },
};

// scheme-mode: indexed — vein bands cycle through palette[0..7]
export const marbleVeinDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Marble Vein Drift',
  description: 'Flowing marble veins that drift longitudinally like molten stone — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': two sine calls + a couple of arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./marble-vein-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const veinPhase = getParam(options, paramDefs, 'veinPhase');
      const veinFrequency = getParam(options, paramDefs, 'veinFrequency');
      const warpAmount = getParam(options, paramDefs, 'warpAmount');

      // Same order / fold as generate().
      return {
        u_freq: veinFrequency * granularity, // freq + granularity folded
        u_veinPhase: veinPhase,
        u_warpAmount: warpAmount,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const veinFrequency = getParam(options, paramDefs, 'veinFrequency');
    const freq = veinFrequency * granularity;
    const veinPhase = getParam(options, paramDefs, 'veinPhase');
    const warpAmount = getParam(options, paramDefs, 'warpAmount');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const TWO_PI = Math.PI * 2;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;

        // Cross-warp: second ridge bends the first.
        const warp = Math.sin(py * freq * TWO_PI) * warpAmount;
        const ridge = px * freq + warp + veinPhase;

        const bucketRaw = Math.floor(ridge);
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
