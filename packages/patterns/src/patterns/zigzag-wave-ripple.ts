/**
 * zigzag-wave-ripple.ts — a zigzag wave rippling across the field (animated)
 *
 * Basics Wave 1, batch basic-147 (zigzag-chevron family, epic pgen#2934).
 *
 * Horizontal zigzag bands where the zigzag teeth themselves travel sideways. The
 * triangular wave's argument carries `wavePhase` (`tri(x*freq + wavePhase)`), so
 * the peaks ripple across the width while the band stack stays put. The summed
 * band coordinate is floor-bucketed into the palette. NO time math — `wavePhase`
 * is host-resolved per frame.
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

const PATTERN_NAME = 'zigzag-wave-ripple';

const PALETTE_SIZE = 8;

const BASE_ROWS = 7;

const paramDefs: ParamDef[] = [
  // Travels the zigzag teeth sideways. One unit = one tooth period. Default 0.
  {
    type: 'slider',
    key: 'wavePhase',
    label: 'Wave Phase',
    min: -4,
    max: 4,
    step: 0.005,
    defaultValue: 0,
  },
  // Ripple amplitude (row units of vertical band displacement).
  {
    type: 'slider',
    key: 'rippleAmp',
    label: 'Ripple Amplitude',
    min: 0.2,
    max: 4,
    step: 0.05,
    defaultValue: 1.5,
  },
  // Zigzag tooth frequency across the width.
  {
    type: 'slider',
    key: 'waveFreq',
    label: 'Wave Frequency',
    min: 1,
    max: 14,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps wavePhase by exactly one tooth period per 4s
 * loop, so the ripple travels seamlessly across the field.
 */
const defaultModulations: Record<string, ParamModulation> = {
  wavePhase: {
    paramKey: 'wavePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — zigzag bands cycle through palette[0..7]
export const zigzagWaveRipple: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Zigzag Wave Ripple',
  description: 'A zigzag wave whose teeth ripple sideways — minimal GPU cost',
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
    loadFragSource: () => import('./zigzag-wave-ripple.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const wavePhase = getParam(options, paramDefs, 'wavePhase');
      const rippleAmp = getParam(options, paramDefs, 'rippleAmp');
      const waveFreq = getParam(options, paramDefs, 'waveFreq');

      const rows = Math.fround(BASE_ROWS * granularity);

      return {
        u_rows: rows,
        u_wavePhase: wavePhase,
        u_rippleAmp: rippleAmp,
        u_waveFreq: waveFreq,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const wavePhase = getParam(options, paramDefs, 'wavePhase');
    const rippleAmp = getParam(options, paramDefs, 'rippleAmp');
    const waveFreq = getParam(options, paramDefs, 'waveFreq');

    const rows = Math.fround(BASE_ROWS * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ny = (y - height / 2) / shortEdge;
      const row = ny * rows;
      for (let x = 0; x < width; x++) {
        const nx = (x - width / 2) / shortEdge;

        // Traveling triangular wave: phase shifts the teeth sideways.
        const t = nx * waveFreq + wavePhase;
        const tri = Math.abs(t - Math.floor(t) - 0.5) * 2;

        const band = row + tri * rippleAmp;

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
