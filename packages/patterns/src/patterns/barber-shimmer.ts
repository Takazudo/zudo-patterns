import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, hexToRgb, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'barber-shimmer';
const TWO_PI = Math.PI * 2;

/**
 * Animated GLSL pattern: endlessly scrolling diagonal barber-pole stripes.
 * The stripe coordinate is wrapped with fract() and the motion `phase`
 * advances it by one full period per loop, so the scroll is seamless. Same
 * authoring template as plasma.ts.
 */
const paramDefs: ParamDef[] = [
  // Stripe spatial frequency. Seed-randomized for per-seed variety on the CPU
  // path (the GPU reads its default — documented delta in barber-shimmer.frag).
  { type: 'slider', key: 'frequency', label: 'Frequency', min: 1, max: 8, step: 0.1, defaultValue: 3 },
  // Number of fg colours cycled per stripe period.
  { type: 'slider', key: 'bands', label: 'Bands', min: 1, max: 7, step: 1, defaultValue: 4 },
  // Stripe edge sharpness (0 = smooth ramp, 1 = hard bands).
  { type: 'slider', key: 'sharpness', label: 'Sharpness', min: 0, max: 1, step: 0.05, defaultValue: 0.6, advanced: true },
  // MOTION param — neutral 0; driven by the default sawtooth LFO below.
  { type: 'slider', key: 'phase', label: 'Phase', min: -6.2832, max: 6.2832, step: 0.001, defaultValue: 0 },
  // Granularity (zoom) knob. Seed-randomizes like any slider (pgen#3474); the
  // granularity:true flag now marks only the zoom-knob identity (render-path
  // oversample compensation), not a randomization exclusion.
  granularityParam(),
];

// One full sawtooth sweep of phase across [0, 2π) per loop = seamless scroll.
const defaultModulations: Record<string, ParamModulation> = {
  phase: {
    paramKey: 'phase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

/** Cyclic colour ramp over `bands` fg colours (sRGB-byte lerp — frag delta #2). */
function rampColor(t: number, fg: [number, number, number][], bands: number): [number, number, number] {
  const ft = (((t % 1) + 1) % 1) * bands;
  const i = Math.floor(ft);
  const f = ft - i;
  const a = fg[i % bands];
  const b = fg[(i + 1) % bands];
  return [
    Math.round(a[0] + (b[0] - a[0]) * f),
    Math.round(a[1] + (b[1] - a[1]) * f),
    Math.round(a[2] + (b[2] - a[2]) * f),
  ];
}

// scheme-mode: cyclic — fg ramp, bg unused
export const barberShimmer: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Barber Shimmer',
  description: 'Endlessly scrolling diagonal barber-pole stripes cycling the foreground palette',
  paramDefs,
  defaultModulations,
  animatable: { defaultDurationMs: 6000, defaultFps: 30, loopable: true },
  perfScore: {
    reference: { isolated_p75_ms: 0.3, composite_4_p75_ms: 0.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./barber-shimmer.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const frequency = getParam(options, paramDefs, 'frequency');
      // u_baseK is the PRE-granularity stripe scale (k BEFORE dividing by
      // granularity). The shader needs it to anchor the granularity zoom of the
      // stripe-normal phase about the canvas center (see the "Granularity Root
      // Point" block in barber-shimmer.frag). At granularity=1, u_baseK == the
      // folded k and the recenter term vanishes (identity-at-1).
      return {
        u_freq: frequency,
        u_baseK: frequency * 0.001, // pre-granularity stripe scale, for center anchor
        u_bands: getParam(options, paramDefs, 'bands'),
        u_sharp: getParam(options, paramDefs, 'sharpness'),
        u_phase: getParam(options, paramDefs, 'phase'),
        u_granularity: granularity,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    // Seed-randomize every static (non-motion-offset) key. `phase` is
    // excluded automatically (symmetric motion-offset slider, default 0).
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { fgColors } = setupPatternColors(options);
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);

    const granularity = getParam(options, paramDefs, 'granularity');
    const freq = getParam(options, paramDefs, 'frequency');
    const bands = Math.max(1, Math.min(7, Math.round(getParam(options, paramDefs, 'bands'))));
    const sharp = getParam(options, paramDefs, 'sharpness');
    const phase = getParam(options, paramDefs, 'phase');
    const seedShift = rand(); // per-seed offset (GPU mirror: u_seed)

    const baseK = freq * 0.001;

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    // Adaptive step: bigger canvases use bigger blocks to stay cheap on the CPU.
    const step = Math.max(1, Math.round(Math.min(width, height) / 600));

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        // ── Granularity Root Point — anchor the stripe-normal phase at CENTER ──
        // Granularity folds into k (∝ 1/granularity). Naively `(x+y)*k` pins the
        // stripe phase to 0 at the top-left corner (x+y=0), so growing granularity
        // zooms the grating out of the corner. Re-root the stripe-normal axis
        // (x+y) about the canvas centre via centeredCoord: pixel-space (minDim=1),
        // baseScale = baseK, and granularity passed as its RECIPROCAL because
        // barber's k DIVIDES by granularity (centeredCoord multiplies by it). The
        // recentered stripe coordinate is wx + wy. At granularity=1 this reduces
        // to (x+y)*baseK exactly (identity-at-1). The diagonal direction and the
        // phase scroll are unchanged — only the zoom root moves.
        const { wx, wy } = centeredCoord(x, y, width, height, 1, baseK, 1 / granularity);
        // Diagonal stripe coord scrolled by phase; fract keeps it periodic.
        let s = wx + wy - phase / TWO_PI + seedShift;
        s = ((s % 1) + 1) % 1;
        const banded = Math.floor(s * bands) / bands;
        const st = s + (banded - s) * sharp;
        const [r, g, b] = rampColor(st, fg, bands);

        for (let sy = 0; sy < step && y + sy < height; sy++) {
          for (let sx = 0; sx < step && x + sx < width; sx++) {
            const idx = ((y + sy) * width + (x + sx)) * 4;
            data[idx] = r;
            data[idx + 1] = g;
            data[idx + 2] = b;
            data[idx + 3] = 255;
          }
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
