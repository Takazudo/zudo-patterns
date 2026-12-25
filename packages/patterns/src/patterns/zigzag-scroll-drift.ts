/**
 * zigzag-scroll-drift.ts — horizontally drifting zigzag bands (animated)
 *
 * Basics Wave 1, batch basic-147 (zigzag-chevron family, epic pgen#2934).
 *
 * A vertical stack of zigzag bands. Each pixel's band index is
 * `floor(y*rows + tri(y) horizontal-offset ...)` — actually the zigzag is
 * carried in x: the band boundary wobbles left/right by a triangular wave of y,
 * and `scrollPhase` drifts the whole field sideways. Floor() buckets the band
 * coordinate into palette[0..7]. NO time math — `scrollPhase` is host-resolved.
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

const PATTERN_NAME = 'zigzag-scroll-drift';

const PALETTE_SIZE = 8;

// Base number of vertical zigzag bands across the short edge at granularity 1.
const BASE_BANDS = 7;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'scrollPhase',
    label: 'Scroll Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // Sideways zigzag amplitude (band units of horizontal wobble).
  {
    type: 'slider',
    key: 'zigAmp',
    label: 'Zigzag Amplitude',
    min: 0.2,
    max: 4,
    step: 0.05,
    defaultValue: 1.2,
  },
  // Vertical zigzag frequency (number of teeth down the height).
  {
    type: 'slider',
    key: 'zigFreq',
    label: 'Zigzag Frequency',
    min: 1,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 drifts scrollPhase across one full palette cycle per
 * 4s loop, so the zigzag bands slide sideways seamlessly.
 */
const defaultModulations: Record<string, ParamModulation> = {
  scrollPhase: {
    paramKey: 'scrollPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — zigzag bands cycle through palette[0..7]
export const zigzagScrollDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Zigzag Scroll Drift',
  description: 'Vertical zigzag bands drifting sideways — minimal GPU cost',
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
    loadFragSource: () => import('./zigzag-scroll-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const scrollPhase = getParam(options, paramDefs, 'scrollPhase');
      const zigAmp = getParam(options, paramDefs, 'zigAmp');
      const zigFreq = getParam(options, paramDefs, 'zigFreq');

      const bands = Math.fround(BASE_BANDS * granularity);

      return {
        u_bands: bands,
        u_scrollPhase: scrollPhase,
        u_zigAmp: zigAmp,
        u_zigFreq: zigFreq,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const scrollPhase = getParam(options, paramDefs, 'scrollPhase');
    const zigAmp = getParam(options, paramDefs, 'zigAmp');
    const zigFreq = getParam(options, paramDefs, 'zigFreq');

    const bands = Math.fround(BASE_BANDS * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ny = (y - height / 2) / shortEdge;

      // Triangular wave of y → the sideways zigzag wobble.
      const ty = ny * zigFreq;
      const tri = Math.abs(ty - Math.floor(ty) - 0.5) * 2;

      for (let x = 0; x < width; x++) {
        const nx = (x - width / 2) / shortEdge;

        // Band coordinate: horizontal stack + zigzag wobble + sideways drift.
        const band = nx * bands + tri * zigAmp + scrollPhase;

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
