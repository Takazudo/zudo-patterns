/**
 * ric-rac-zigzag-wave — travelling ric-rac (zigzag) wave bands (animated)
 *
 * Basics Wave 1, batch basic-148 (waves-scallops), epic pgen#2934.
 *
 * Diagonal ric-rac chevrons: a triangle (zigzag) wave displaces horizontal
 * palette bands, giving the classic ric-rac braid silhouette. The bands travel
 * vertically with the host-resolved `zigzagPhase` param (default 0). Band
 * membership is a hard floor() bucket so CPU generate() byte-matches the GPU
 * u_modActive==0.0 static branch. No time math in the shader.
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

const PATTERN_NAME = 'ric-rac-zigzag-wave';
const PALETTE_SIZE = 8;

const BASE_BAND = 40;

const paramDefs: ParamDef[] = [
  // Motion carrier — vertical zigzag scroll (pixels); host-resolved, default 0.
  {
    type: 'slider',
    key: 'zigzagPhase',
    label: 'Zigzag Phase',
    min: -512,
    max: 512,
    step: 0.5,
    defaultValue: 0,
  },
  // Structural — zigzag amplitude (pixels of horizontal throw).
  {
    type: 'slider',
    key: 'zigzagAmp',
    label: 'Zigzag Amplitude',
    min: 0,
    max: 80,
    step: 1,
    defaultValue: 34,
  },
  // Structural — zigzag wavelength (pixels per full triangle period).
  {
    type: 'slider',
    key: 'zigzagLength',
    label: 'Zigzag Length',
    min: 40,
    max: 320,
    step: 1,
    defaultValue: 120,
  },
  granularityParam(),
];

/** Sawtooth LFO ramps zigzagPhase one full palette cycle per 4s loop. */
const defaultModulations: Record<string, ParamModulation> = {
  zigzagPhase: {
    paramKey: 'zigzagPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [BASE_BAND * PALETTE_SIZE],
  },
};

/** Triangle (zigzag) wave in [-1,1], period 1. Mirrors the .frag. */
function triangle(t: number): number {
  const f = t - Math.floor(t); // fract → [0,1)
  return 4 * Math.abs(f - 0.5) - 1; // [-1,1]
}

// scheme-mode: indexed — ric-rac bands cycle through palette[0..7]
export const ricRacZigzagWave: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Ric-Rac Zigzag Wave',
  description: 'Travelling ric-rac zigzag chevron bands',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one triangle-wave eval + a floor() bucket per pixel, no fbm/loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./ric-rac-zigzag-wave.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const zigzagPhase = getParam(options, paramDefs, 'zigzagPhase');
      const zigzagAmp = getParam(options, paramDefs, 'zigzagAmp');
      const zigzagLength = getParam(options, paramDefs, 'zigzagLength');

      return {
        u_band: BASE_BAND / granularity, // granularity folded here
        u_zigzagPhase: zigzagPhase,
        u_zigzagAmp: zigzagAmp,
        u_zigzagLength: zigzagLength,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const band = BASE_BAND / granularity;
    const zigzagPhase = getParam(options, paramDefs, 'zigzagPhase');
    const zigzagAmp = getParam(options, paramDefs, 'zigzagAmp');
    const zigzagLength = getParam(options, paramDefs, 'zigzagLength');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const disp = zigzagAmp * triangle(x / zigzagLength);
        const coord = (y - disp + zigzagPhase) / band;
        const bucketRaw = Math.floor(coord);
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
