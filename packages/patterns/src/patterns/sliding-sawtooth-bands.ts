/**
 * sliding-sawtooth-bands.ts — sawtooth ramp bands sliding sideways (animated)
 *
 * Basics Wave 1, batch basic-147 (zigzag-chevron family, epic pgen#2934).
 *
 * A sawtooth (asymmetric ramp) cousin of the zigzag: instead of a symmetric
 * triangular `abs()`, the ramp is a plain `fract()`, giving each band a steep
 * cliff and a long slope. The ramp displaces a horizontal band stack and
 * `slidePhase` slides it sideways. floor()-bucketed into the palette. NO time
 * math — `slidePhase` is host-resolved per frame.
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

const PATTERN_NAME = 'sliding-sawtooth-bands';

const PALETTE_SIZE = 8;

const BASE_BANDS = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'slidePhase',
    label: 'Slide Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // Sawtooth ramp amplitude (band units of horizontal displacement).
  {
    type: 'slider',
    key: 'rampAmp',
    label: 'Ramp Amplitude',
    min: 0.2,
    max: 6,
    step: 0.05,
    defaultValue: 2,
  },
  // Sawtooth tooth frequency down the height.
  {
    type: 'slider',
    key: 'rampFreq',
    label: 'Ramp Frequency',
    min: 1,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 slides slidePhase across one full palette cycle per 4s
 * loop, so the ramp bands slide sideways seamlessly.
 */
const defaultModulations: Record<string, ParamModulation> = {
  slidePhase: {
    paramKey: 'slidePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — sawtooth bands cycle through palette[0..7]
export const slidingSawtoothBands: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Sliding Sawtooth Bands',
  description: 'Asymmetric sawtooth ramp bands sliding sideways — minimal GPU cost',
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
    loadFragSource: () => import('./sliding-sawtooth-bands.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const slidePhase = getParam(options, paramDefs, 'slidePhase');
      const rampAmp = getParam(options, paramDefs, 'rampAmp');
      const rampFreq = getParam(options, paramDefs, 'rampFreq');

      const bands = Math.fround(BASE_BANDS * granularity);

      return {
        u_bands: bands,
        u_slidePhase: slidePhase,
        u_rampAmp: rampAmp,
        u_rampFreq: rampFreq,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const slidePhase = getParam(options, paramDefs, 'slidePhase');
    const rampAmp = getParam(options, paramDefs, 'rampAmp');
    const rampFreq = getParam(options, paramDefs, 'rampFreq');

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

      // Sawtooth ramp of y → asymmetric horizontal displacement (cliff + slope).
      const ty = ny * rampFreq;
      const saw = ty - Math.floor(ty); // fract() in [0,1)

      for (let x = 0; x < width; x++) {
        const nx = (x - width / 2) / shortEdge;

        // Band coordinate: horizontal stack + sawtooth ramp + sideways slide.
        const band = nx * bands + saw * rampAmp + slidePhase;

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
