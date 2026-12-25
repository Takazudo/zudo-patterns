/**
 * contour-band-scroll.ts — scrolling topographic contour bands over an fBm field
 * (animated).
 *
 * Noise, Flow & Marble batch basic-168 (epic pgen#2957, sub pgen#2979).
 *
 * A multi-octave value-noise (fBm) height field is sliced into evenly spaced
 * contour bands by taking `fract(h * contourFreq)`. A modulatable phase param
 * (`scrollPhase`) is added to that contour coordinate so the elevation bands
 * scroll up the slope like a moving topographic map. NO time math in the shader —
 * `scrollPhase` is host-resolved per frame.
 *
 * CPU↔GPU parity: the fBm height uses the value-noise twin (fbm2D mirrors the
 * GLSL fbmVN built on parity-safe hash21-lattice valueNoise) and both paths band
 * the scrolled contour coordinate with the same hard floor(). At scrollPhase=0 the
 * CPU static frame byte-matches the GPU u_modActive==0.0 branch.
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
import { fbm2D } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'contour-band-scroll';
const PALETTE_SIZE = 8;
const f = Math.fround;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'scrollPhase',
    label: 'Scroll Phase',
    min: -20,
    max: 20,
    step: 0.01,
    defaultValue: 0,
  },
  // How many contour rings span the [0,1] fBm height (elevation lines density).
  {
    type: 'slider',
    key: 'contourFreq',
    label: 'Contour Frequency',
    min: 2,
    max: 24,
    step: 0.5,
    defaultValue: 8,
  },
  // fBm octave count. Bounded so per-pixel cost stays sane at large sizes.
  {
    type: 'slider',
    key: 'octaves',
    label: 'Octaves',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  scrollPhase: {
    paramKey: 'scrollPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full contour band per loop → seamless scroll
  },
};

// scheme-mode: indexed — scrolled fBm contour bands bucketed across palette[0..7].
export const contourBandScroll: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Contour Band Scroll',
  description:
    'Topographic elevation contours over a fractal-noise terrain, their bands scrolling steadily uphill like a moving relief map.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'medium': bounded-octave fBm value-noise per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 5.0, composite_4_p75_ms: 10.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./contour-band-scroll.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const scrollPhase = getParam(options, paramDefs, 'scrollPhase');
      const contourFreq = getParam(options, paramDefs, 'contourFreq');
      const octaves = getParam(options, paramDefs, 'octaves');
      const baseFreq = 3.0;
      return {
        u_freq: f(baseFreq * granularity),
        u_scrollPhase: scrollPhase,
        u_contourFreq: contourFreq,
        u_octaves: octaves,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const scrollPhase = getParam(options, paramDefs, 'scrollPhase');
    const contourFreq = getParam(options, paramDefs, 'contourFreq');
    const octaves = getParam(options, paramDefs, 'octaves');
    const freq = f(3.0 * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const minDim = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = f(y / minDim);
      for (let x = 0; x < width; x++) {
        const ux = f(x / minDim);
        const sx = f(ux * freq);
        const sy = f(uy * freq);

        const h = fbm2D(sx, sy, octaves);

        // Contour coordinate: slice the height, scroll it, fold into [0,1).
        const cArg = f(f(h * contourFreq) + scrollPhase);
        const v = f(cArg - Math.floor(cArg));

        const bandF = Math.floor(f(v * PALETTE_SIZE));
        const bucket = ((bandF % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
