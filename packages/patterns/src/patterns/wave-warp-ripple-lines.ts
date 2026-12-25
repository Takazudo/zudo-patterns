/**
 * wave-warp-ripple-lines.ts — animated GLSL pattern: wave-displaced stripes
 *
 * Stripes & Lines family, animated. Vertical palette stripes are displaced
 * horizontally by a sine wave whose phase travels down the canvas, so the whole
 * stripe field ripples like a flag. Motion comes from a host-resolved
 * `wavePhase`; NO time math in the shader.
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

const PATTERN_NAME = 'wave-warp-ripple-lines';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Number of vertical stripes across the canvas width (before granularity).
  {
    type: 'slider',
    key: 'stripeCount',
    label: 'Stripe Count',
    min: 4,
    max: 30,
    step: 1,
    defaultValue: 14,
  },
  // Horizontal displacement amplitude, as a fraction of one stripe width.
  {
    type: 'slider',
    key: 'amplitude',
    label: 'Wave Amplitude',
    min: 0,
    max: 2,
    step: 0.05,
    defaultValue: 0.8,
  },
  // Number of vertical wave cycles down the canvas height.
  {
    type: 'slider',
    key: 'waveCycles',
    label: 'Wave Cycles',
    min: 0.5,
    max: 6,
    step: 0.1,
    defaultValue: 2.5,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Wave phase offset (in turns). Host pre-resolves modulation; NO time math in
  // the shader. Default MUST be 0.
  {
    type: 'slider',
    key: 'wavePhase',
    label: 'Wave Phase',
    min: -1,
    max: 1,
    step: 0.005,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1, depth=1 advances wavePhase through one full turn per
 * 4s loop, so the ripple travels down the stripes and returns to its t=0 shape
 * at loop end (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  wavePhase: {
    paramKey: 'wavePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — rippling vertical stripes cycle through palette[0..7]
export const waveWarpRippleLines: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Wave Warp Ripple Lines',
  description: 'Vertical stripes displaced by a travelling sine wave so the field ripples like a flag',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': one sin() displacement + a floor() bucket per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./wave-warp-ripple-lines.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const stripeCount = getParam(options, paramDefs, 'stripeCount');
      const amplitude = getParam(options, paramDefs, 'amplitude');
      const waveCycles = getParam(options, paramDefs, 'waveCycles');
      const wavePhase = getParam(options, paramDefs, 'wavePhase');

      return {
        u_stripeCount: stripeCount * granularity, // granularity folded into stripe density
        u_amplitude: amplitude,
        u_waveCycles: waveCycles,
        u_wavePhase: wavePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const stripeCount = getParam(options, paramDefs, 'stripeCount') * granularity;
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const waveCycles = getParam(options, paramDefs, 'waveCycles');
    const wavePhase = getParam(options, paramDefs, 'wavePhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = y / Math.max(1, height - 1);
      // Sine displacement (in stripe units) travelling down the canvas.
      const disp = amplitude * Math.sin((v * waveCycles + wavePhase) * TWO_PI);
      for (let x = 0; x < width; x++) {
        const u = x / Math.max(1, width - 1);
        const stripeCoord = u * stripeCount + disp;
        const bucketRaw = Math.floor(stripeCoord);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const [r, g, b] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
