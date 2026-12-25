/**
 * roller-wave-tide-scroll — rolling sine-wave tide bands (animated GLSL pattern)
 *
 * Basics Wave 1, batch basic-148 (waves-scallops), epic pgen#2934.
 *
 * Horizontal palette bands whose boundaries undulate as a stack of sine waves.
 * The whole field scrolls vertically with a host-resolved phase param
 * (`tidePhase`, default 0) so the rollers rush down the canvas. The band a pixel
 * falls into is a hard floor() bucket of (y − waveSum + phase), byte-matched
 * across CPU generate() and the GPU u_modActive==0.0 static branch. No time math
 * in the shader — motion is host-resolved per frame.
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

const PATTERN_NAME = 'roller-wave-tide-scroll';
const PALETTE_SIZE = 8;

// Base band height in pixels at granularity=1. granularity divides this.
const BASE_BAND = 56;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ───────────────────────────────────────────────────────
  // Vertical scroll of the rollers (pixels). Host runs resolveModulatedParams
  // before buildUniforms / generate(); default 0 = static (Convention 2).
  {
    type: 'slider',
    key: 'tidePhase',
    label: 'Tide Phase',
    min: -512,
    max: 512,
    step: 0.5,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ─────────────
  // Amplitude of the undulating band boundary (pixels).
  {
    type: 'slider',
    key: 'waveAmp',
    label: 'Wave Amplitude',
    min: 0,
    max: 40,
    step: 0.5,
    defaultValue: 18,
  },
  // Horizontal wavelength of the rollers (pixels per cycle).
  {
    type: 'slider',
    key: 'waveLength',
    label: 'Wave Length',
    min: 60,
    max: 600,
    step: 1,
    defaultValue: 220,
  },
  // Number of summed sine harmonics for a non-trivial roller profile.
  {
    type: 'slider',
    key: 'harmonics',
    label: 'Harmonics',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps tidePhase across one full band per 4s loop, so
 * the rollers scroll smoothly and wrap seamlessly (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  tidePhase: {
    paramKey: 'tidePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [BASE_BAND * PALETTE_SIZE], // one full palette cycle per loop
  },
};

const TWO_PI = Math.PI * 2;

/** Summed-harmonic roller displacement at column x. Mirrors the .frag. */
function waveSum(x: number, waveAmp: number, waveLength: number, harmonics: number): number {
  let s = 0;
  for (let k = 1; k <= 4; k++) {
    // Unconditional loop to 4 so CPU and GPU iterate identically; harmonics
    // gates the contribution (k <= harmonics) rather than the loop bound.
    const active = k <= harmonics ? 1 : 0;
    s += active * (waveAmp / k) * Math.sin((TWO_PI * k * x) / waveLength);
  }
  return s;
}

// scheme-mode: indexed — bands cycle through palette[0..7]
export const rollerWaveTideScroll: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Roller Wave Tide Scroll',
  description: 'Rolling sine-wave tide bands scrolling down the canvas',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a handful of sin() + a floor() bucket per pixel, no fbm/loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.3 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./roller-wave-tide-scroll.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const tidePhase = getParam(options, paramDefs, 'tidePhase');
      const waveAmp = getParam(options, paramDefs, 'waveAmp');
      const waveLength = getParam(options, paramDefs, 'waveLength');
      const harmonics = getParam(options, paramDefs, 'harmonics');

      return {
        u_band: BASE_BAND / granularity, // granularity folded here
        u_tidePhase: tidePhase,
        u_waveAmp: waveAmp,
        u_waveLength: waveLength,
        u_harmonics: harmonics,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const band = BASE_BAND / granularity;
    const tidePhase = getParam(options, paramDefs, 'tidePhase');
    const waveAmp = getParam(options, paramDefs, 'waveAmp');
    const waveLength = getParam(options, paramDefs, 'waveLength');
    const harmonics = getParam(options, paramDefs, 'harmonics');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const disp = waveSum(x, waveAmp, waveLength, harmonics);
        const coord = (y - disp + tidePhase) / band;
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
