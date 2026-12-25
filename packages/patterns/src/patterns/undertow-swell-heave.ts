/**
 * undertow-swell-heave — undulating ocean swell height field (animated)
 *
 * Basics Wave 1, batch basic-148 (waves-scallops), epic pgen#2934.
 *
 * A 2D swell height field built from two crossing sine trains. The height is
 * hard-bucketed into palette contour bands, so the canvas reads as undulating
 * swell topography. The whole field heaves with the host-resolved `heavePhase`
 * param (default 0), advancing both sine trains in lockstep. CPU generate()
 * byte-matches the GPU u_modActive==0.0 static branch. No time math.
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

const PATTERN_NAME = 'undertow-swell-heave';
const PALETTE_SIZE = 8;

// Base swell wavelength in pixels at granularity=1. granularity divides this.
const BASE_WAVELENGTH = 180;

const paramDefs: ParamDef[] = [
  // Motion carrier — swell heave phase (radians); host-resolved, default 0.
  {
    type: 'slider',
    key: 'heavePhase',
    label: 'Heave Phase',
    min: -6.2832,
    max: 6.2832,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural — number of palette contour bands the height field is sliced into.
  {
    type: 'slider',
    key: 'contourBands',
    label: 'Contour Bands',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 6,
  },
  // Structural — angle (deg) between the two crossing sine trains.
  {
    type: 'slider',
    key: 'crossAngle',
    label: 'Cross Angle',
    min: 10,
    max: 90,
    step: 1,
    defaultValue: 55,
  },
  // Structural — relative amplitude of the second (undertow) train.
  {
    type: 'slider',
    key: 'undertowAmp',
    label: 'Undertow Amp',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.6,
  },
  granularityParam(),
];

/** Sine LFO over [-2π,2π] per 4s loop heaves the swell back and forth. */
const defaultModulations: Record<string, ParamModulation> = {
  heavePhase: {
    paramKey: 'heavePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI],
  },
};

const DEG2RAD = Math.PI / 180;
const TWO_PI = Math.PI * 2;

// scheme-mode: indexed — swell contours cycle through palette[0..7]
export const undertowSwellHeave: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Undertow Swell Heave',
  description: 'Undulating ocean swell sliced into heaving contour bands',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': two sin() + a floor() bucket per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.3 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./undertow-swell-heave.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const heavePhase = getParam(options, paramDefs, 'heavePhase');
      const contourBands = getParam(options, paramDefs, 'contourBands');
      const crossAngle = getParam(options, paramDefs, 'crossAngle');
      const undertowAmp = getParam(options, paramDefs, 'undertowAmp');

      return {
        u_wavelength: BASE_WAVELENGTH / granularity, // granularity folded here
        u_heavePhase: heavePhase,
        u_contourBands: contourBands,
        u_crossAngle: crossAngle * DEG2RAD,
        u_undertowAmp: undertowAmp,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const wavelength = BASE_WAVELENGTH / granularity;
    const heavePhase = getParam(options, paramDefs, 'heavePhase');
    const contourBands = getParam(options, paramDefs, 'contourBands');
    const crossAngle = getParam(options, paramDefs, 'crossAngle') * DEG2RAD;
    const undertowAmp = getParam(options, paramDefs, 'undertowAmp');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const k = TWO_PI / wavelength;
    // Train 1 travels along +x; train 2 along the cross-angle direction.
    const d2x = Math.cos(crossAngle);
    const d2y = Math.sin(crossAngle);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const h1 = Math.sin(k * x + heavePhase);
        const h2 = Math.sin(k * (x * d2x + y * d2y) - heavePhase);
        const swell = h1 + undertowAmp * h2; // range ~[-(1+amp), 1+amp]
        // Normalize to [0,1) then bucket into contour bands.
        const norm = (swell / (1 + undertowAmp)) * 0.5 + 0.5;
        const bandRaw = Math.floor(norm * contourBands);
        const band = ((bandRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
        const [cr, cg, cb] = colors[band];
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
