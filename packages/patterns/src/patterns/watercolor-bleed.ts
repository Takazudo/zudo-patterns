import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import {
  createNoise2D,
  fbm,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'watercolor-bleed';
const TWO_PI = Math.PI * 2;

/**
 * Animated GLSL pattern: soft overlapping fbm blotches in a few fg colours,
 * layered with partial alpha over a paper background so colours bleed and
 * breathe. Each blotch samples fbm offset by a small circle driven by the
 * motion `phase`; the circle parameterisation makes the loop seamless. Same
 * authoring template as plasma.ts.
 */
const paramDefs: ParamDef[] = [
  // fbm spatial scale. Seed-randomized for per-seed variety on the CPU path
  // (the GPU reads its default — documented delta in watercolor-bleed.frag).
  { type: 'slider', key: 'scale', label: 'Scale', min: 1, max: 6, step: 0.1, defaultValue: 3 },
  // Blotch edge centre — lower = larger blotches.
  { type: 'slider', key: 'edge', label: 'Edge', min: 0, max: 1, step: 0.02, defaultValue: 0.5 },
  // Blotch edge softness — higher = softer bleeding.
  { type: 'slider', key: 'soft', label: 'Softness', min: 0, max: 1, step: 0.02, defaultValue: 0.4, advanced: true },
  // MOTION param — neutral 0; driven by the default sawtooth LFO below.
  { type: 'slider', key: 'phase', label: 'Phase', min: -6.2832, max: 6.2832, step: 0.001, defaultValue: 0 },
  // Granularity (zoom) knob. Seed-randomizes like any slider (pgen#3474); the
  // granularity:true flag now marks only the zoom-knob identity (render-path
  // oversample compensation), not a randomization exclusion.
  granularityParam(),
];

// One full sawtooth sweep of phase across [0, 2π) per loop = seamless drift.
const defaultModulations: Record<string, ParamModulation> = {
  phase: {
    paramKey: 'phase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: cyclic
export const watercolorBleed: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Watercolor Bleed',
  description: 'Soft overlapping blotches of color that bleed and spread into one another over a paper-like background, like wet watercolor paint',
  paramDefs,
  defaultModulations,
  animatable: { defaultDurationMs: 6000, defaultFps: 30, loopable: true },
  perfScore: {
    reference: { isolated_p75_ms: 0.3, composite_4_p75_ms: 0.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./watercolor-bleed.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      return {
        u_scale: getParam(options, paramDefs, 'scale'),
        u_edge: getParam(options, paramDefs, 'edge'),
        u_soft: getParam(options, paramDefs, 'soft'),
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
    const { bg, fgColors } = setupPatternColors(options);
    const bgRgb = hexToRgb(bg) as [number, number, number];
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);

    const granularity = getParam(options, paramDefs, 'granularity');
    const scale = getParam(options, paramDefs, 'scale');
    const edge = getParam(options, paramDefs, 'edge');
    const soft = Math.max(0.02, getParam(options, paramDefs, 'soft'));
    const phase = getParam(options, paramDefs, 'phase');

    // Per-seed spatial offset (GPU mirror: u_seed * 37). Drawn BEFORE the noise
    // table so the rand() stream stays in a documented order.
    const seedOff = rand() * 37;
    // Seeded simplex noise table (consumes 256 rand() draws — must come last).
    const noise = createNoise2D(rand);

    const sMin = Math.min(width, height);
    const k = scale / granularity;
    // Granularity Root Point: anchor the granularity zoom about the canvas center.
    // baseK is k at granularity=1 (== scale); the recenter term vanishes there.
    // Mirrors the GPU idiom in watercolor-bleed.frag.
    const cu = width / 2 / sMin;
    const cv = height / 2 / sMin;
    const quarter = Math.PI / 2;

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    // Adaptive step: bigger canvases use bigger blocks to stay cheap on the CPU.
    const step = Math.max(1, Math.round(Math.min(width, height) / 600));

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        // Center-anchored sample coord (≡ (x/sMin)*scale at granularity=1).
        const px = (x / sMin - cu) * k + cu * scale;
        const py = (y / sMin - cv) * k + cv * scale;

        // Paper background base; layer 4 fg blotches with partial alpha.
        let r = bgRgb[0], g = bgRgb[1], b = bgRgb[2];
        for (let n = 0; n < 4; n++) {
          const ca = phase + n * quarter;
          const cx = 0.35 * Math.cos(ca);
          const cy = 0.35 * Math.sin(ca);
          const spx = px + cx + (seedOff + n * 13);
          const spy = py + cy + (seedOff - n * 7);
          const f = fbm(noise, spx, spy, 4) * 0.5 + 0.5;
          // smoothstep(edge, edge+soft, f)
          const t = Math.max(0, Math.min(1, (f - edge) / soft));
          const blotch = t * t * (3 - 2 * t);
          const a = blotch * 0.6;
          const ink = fg[n % 7];
          r = r + (ink[0] - r) * a;
          g = g + (ink[1] - g) * a;
          b = b + (ink[2] - b) * a;
        }
        const ri = Math.round(r), gi = Math.round(g), bi = Math.round(b);

        for (let sy = 0; sy < step && y + sy < height; sy++) {
          for (let sx = 0; sx < step && x + sx < width; sx++) {
            const idx = ((y + sy) * width + (x + sx)) * 4;
            data[idx] = ri;
            data[idx + 1] = gi;
            data[idx + 2] = bi;
            data[idx + 3] = 255;
          }
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
