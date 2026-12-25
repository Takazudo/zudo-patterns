/**
 * peak-pulse-bloom.ts — chevron peaks that pulse and bloom (animated)
 *
 * Basics Wave 1, batch basic-147 (zigzag-chevron family, epic pgen#2934).
 *
 * Chevron rows whose peak amplitude breathes in and out. A wrapped triangular
 * pulse driven by `pulsePhase` scales the chevron displacement and a matching
 * brightness bloom, so the peaks swell and dim together. The band coordinate is
 * floor-bucketed into the palette. NO time math — `pulsePhase` is host-resolved.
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

const PATTERN_NAME = 'peak-pulse-bloom';

const PALETTE_SIZE = 8;

const BASE_ROWS = 8;

const paramDefs: ParamDef[] = [
  // Pulse phase in [0,1) (one full breathe per unit). Default 0 = static.
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
    min: 0,
    max: 1,
    step: 0.001,
    defaultValue: 0,
  },
  // Base chevron peak amplitude (row units) before the pulse scales it.
  {
    type: 'slider',
    key: 'peakAmp',
    label: 'Peak Amplitude',
    min: 0.2,
    max: 4,
    step: 0.05,
    defaultValue: 1.6,
  },
  // Zigzag repeats across the width.
  {
    type: 'slider',
    key: 'peakFreq',
    label: 'Peak Frequency',
    min: 1,
    max: 12,
    step: 1,
    defaultValue: 4,
  },
  // Pulse depth (0 = no breathe, 1 = full swing to zero amplitude).
  {
    type: 'slider',
    key: 'pulseDepth',
    label: 'Pulse Depth',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.6,
  },
  granularityParam(),
];

/**
 * Triangle LFO at rate=1 ramps pulsePhase 0→1 across the 4s loop, producing one
 * full swell-and-settle breathe. (Phase is wrapped to a triangle internally, so
 * a sawtooth driver also loops seamlessly; triangle keeps the LFO symmetric.)
 */
const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — chevron rows cycle through palette[0..7]
export const peakPulseBloom: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Peak Pulse Bloom',
  description: 'Chevron peaks swelling and blooming in a breathe — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./peak-pulse-bloom.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
      const peakAmp = getParam(options, paramDefs, 'peakAmp');
      const peakFreq = getParam(options, paramDefs, 'peakFreq');
      const pulseDepth = getParam(options, paramDefs, 'pulseDepth');

      const rows = Math.fround(BASE_ROWS * granularity);

      return {
        u_rows: rows,
        u_pulsePhase: pulsePhase,
        u_peakAmp: peakAmp,
        u_peakFreq: peakFreq,
        u_pulseDepth: pulseDepth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
    const peakAmp = getParam(options, paramDefs, 'peakAmp');
    const peakFreq = getParam(options, paramDefs, 'peakFreq');
    const pulseDepth = getParam(options, paramDefs, 'pulseDepth');

    const rows = Math.fround(BASE_ROWS * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    // Wrapped triangular pulse of pulsePhase in [0,1]; pulse=1 at phase 0.
    const ph = pulsePhase - Math.floor(pulsePhase);
    const pulse = 1 - Math.abs(ph - 0.5) * 2; // triangle 0→1→0
    const ampScale = 1 - pulseDepth * (1 - pulse);
    const bright = 0.6 + 0.4 * pulse;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ny = (y - height / 2) / shortEdge;
      const row = ny * rows;
      for (let x = 0; x < width; x++) {
        const nx = (x - width / 2) / shortEdge;

        const t = nx * peakFreq;
        const tri = Math.abs(t - Math.floor(t) - 0.5) * 2;

        const band = row + tri * peakAmp * ampScale;

        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr * bright;
        data[idx + 1] = cg * bright;
        data[idx + 2] = cb * bright;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
