/**
 * breathing-pinstripe-pulse.ts — animated GLSL pattern: breathing pinstripes
 *
 * Stripes & Lines family, animated. Thin vertical pinstripes over a base colour
 * whose ink-width pulses (breathes) in and out together. Motion comes from a
 * host-resolved `breathPhase` that modulates the duty cycle; NO time math in the
 * shader.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, hexToRgb, paletteAt } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'breathing-pinstripe-pulse';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Number of pinstripe periods across the canvas width (before granularity).
  {
    type: 'slider',
    key: 'stripePeriods',
    label: 'Stripe Periods',
    min: 6,
    max: 60,
    step: 1,
    defaultValue: 30,
  },
  // Baseline ink width as a fraction of one stripe period.
  {
    type: 'slider',
    key: 'baseWidth',
    label: 'Base Width',
    min: 0.05,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.22,
  },
  // Breathing amplitude: how much the ink width swings around baseWidth.
  {
    type: 'slider',
    key: 'breathAmount',
    label: 'Breath Amount',
    min: 0,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.15,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Breathing phase (in turns) driving the duty cycle. Host pre-resolves
  // modulation; NO time math in the shader. Default MUST be 0.
  {
    type: 'slider',
    key: 'breathPhase',
    label: 'Breath Phase',
    min: -1,
    max: 1,
    step: 0.005,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1, depth=1 sweeps breathPhase through one full turn per 4s
 * loop, so the pinstripes inhale and exhale once and return to their t=0 width
 * at loop end (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  breathPhase: {
    paramKey: 'breathPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: semantic — fg pinstripes over a palette[0] base
export const breathingPinstripePulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Breathing Pinstripe Pulse',
  description: 'Thin vertical pinstripes whose ink width pulses in and out like a slow breath',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': one duty test + a cos() breath per pixel, no loops or noise.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./breathing-pinstripe-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const stripePeriods = getParam(options, paramDefs, 'stripePeriods');
      const baseWidth = getParam(options, paramDefs, 'baseWidth');
      const breathAmount = getParam(options, paramDefs, 'breathAmount');
      const breathPhase = getParam(options, paramDefs, 'breathPhase');

      return {
        u_stripePeriods: stripePeriods * granularity, // granularity folded into stripe density
        u_baseWidth: baseWidth,
        u_breathAmount: breathAmount,
        u_breathPhase: breathPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const stripePeriods = getParam(options, paramDefs, 'stripePeriods') * granularity;
    const baseWidth = getParam(options, paramDefs, 'baseWidth');
    const breathAmount = getParam(options, paramDefs, 'breathAmount');
    const breathPhase = getParam(options, paramDefs, 'breathPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    // Breathing duty: baseWidth ± breathAmount, clamped to (0,1).
    const duty = Math.min(0.95, Math.max(0.02, baseWidth + breathAmount * Math.cos(breathPhase * TWO_PI)));

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let x = 0; x < width; x++) {
      const u = x / Math.max(1, width - 1);
      const stripeCoord = u * stripePeriods;
      const within = stripeCoord - Math.floor(stripeCoord); // 0..1 across the period
      // Centred ink: within the central `duty` fraction of each period.
      const onInk = Math.abs(within - 0.5) < duty * 0.5;
      // Each period cycles through the 7 fg colours so columns vary.
      const fgIdx = (Math.floor(stripeCoord) % (PALETTE_SIZE - 1)) + 1;
      const c = onInk ? colors[fgIdx] : bg;

      for (let y = 0; y < height; y++) {
        const idx = (y * width + x) * 4;
        data[idx] = c[0];
        data[idx + 1] = c[1];
        data[idx + 2] = c[2];
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
