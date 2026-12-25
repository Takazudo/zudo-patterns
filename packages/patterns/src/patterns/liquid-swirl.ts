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

const PATTERN_NAME = 'liquid-swirl';
const TWO_PI = Math.PI * 2;

/**
 * Animated GLSL pattern: domain-warped marbled "liquid" swirl.
 *
 * p is warped by an fbm whose sample CENTRE orbits on a circle driven by phase,
 * then an angular swirl atan(p) term is folded in; the scalar maps through the
 * fg ramp for a flowing marble look. The only motion is the orbiting centre (a
 * point on a circle) so the sawtooth phase sweep loops seamlessly.
 */
const paramDefs: ParamDef[] = [
  // Base noise scale. Seed-randomized for per-seed variety on the CPU path
  // (the GPU reads its default — documented delta in liquid-swirl.frag).
  { type: 'slider', key: 'scale', label: 'Scale', min: 0.5, max: 3, step: 0.05, defaultValue: 1.4 },
  // Domain-warp strength.
  { type: 'slider', key: 'warpAmt', label: 'Warp', min: 0, max: 2, step: 0.05, defaultValue: 0.9 },
  // Angular swirl weight.
  { type: 'slider', key: 'swirl', label: 'Swirl', min: 0, max: 1, step: 0.05, defaultValue: 0.4, advanced: true },
  // MOTION param — neutral 0; driven by the default sawtooth LFO below.
  { type: 'slider', key: 'phase', label: 'Phase', min: -6.2832, max: 6.2832, step: 0.001, defaultValue: 0 },
  // Granularity (zoom) knob. Seed-randomizes like any slider (pgen#3474); the
  // granularity:true flag now marks only the zoom-knob identity (render-path
  // oversample compensation), not a randomization exclusion.
  granularityParam(),
];

// One full sawtooth sweep of phase across [0, 2π) per loop = seamless orbit.
const defaultModulations: Record<string, ParamModulation> = {
  phase: {
    paramKey: 'phase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

/** Cyclic colour ramp over the 7 fg colours (sRGB-byte lerp — see frag delta #3). */
function rampColor(t: number, fg: [number, number, number][]): [number, number, number] {
  const ft = (((t % 1) + 1) % 1) * 7;
  const i = Math.floor(ft);
  const f = ft - i;
  const a = fg[i % 7];
  const b = fg[(i + 1) % 7];
  return [
    Math.round(a[0] + (b[0] - a[0]) * f),
    Math.round(a[1] + (b[1] - a[1]) * f),
    Math.round(a[2] + (b[2] - a[2]) * f),
  ];
}

// scheme-mode: cyclic — fg ramp, bg unused
export const liquidSwirl: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Liquid Swirl',
  description: 'Animated domain-warped marble field that swirls through the foreground palette',
  paramDefs,
  defaultModulations,
  animatable: { defaultDurationMs: 6000, defaultFps: 30, loopable: true },
  perfScore: {
    reference: { isolated_p75_ms: 0.3, composite_4_p75_ms: 0.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./liquid-swirl.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      return {
        u_scale: getParam(options, paramDefs, 'scale'),
        u_warpAmt: getParam(options, paramDefs, 'warpAmt'),
        u_swirl: getParam(options, paramDefs, 'swirl'),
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
    const scale = getParam(options, paramDefs, 'scale');
    const warpAmt = getParam(options, paramDefs, 'warpAmt');
    const swirl = getParam(options, paramDefs, 'swirl');
    const phase = getParam(options, paramDefs, 'phase');

    // Per-seed noise field (consumes the rand stream after randomizeDefaults).
    // GPU mirror folds u_seed into the noise domain offset instead.
    const noise = createNoise2D(rand);
    const seedOff = rand() * 100; // per-seed domain offset (GPU: u_seed * 37/71)

    const minDim = Math.min(width, height);
    const cx = width / 2;
    const cy = height / 2;
    const k = (scale * 4) / minDim / granularity;

    // Warp-sample centre orbits on a unit circle driven by phase (seamless).
    const ox = Math.cos(phase);
    const oy = Math.sin(phase);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    // Adaptive step: bigger canvases use bigger blocks to stay cheap on the CPU.
    const step = Math.max(1, Math.round(Math.min(width, height) / 600));

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const px = (x - cx) * k;
        const py = (y - cy) * k;

        // First fbm sampled around the orbiting centre -> 2D warp offset.
        const qx = fbm(noise, px + ox + seedOff, py + oy + seedOff, 4);
        const qy = fbm(noise, px + ox + seedOff + 5.2, py + oy + seedOff + 1.3, 4);

        // Domain-warp p by q, then a second fbm for the marble body.
        const wx = px + warpAmt * qx;
        const wy = py + warpAmt * qy;
        const n = fbm(noise, wx + seedOff, wy + seedOff, 5);

        // Angular swirl term folded in.
        const ang = Math.atan2(wy, wx);
        const v = n + swirl * Math.sin(ang * 2 + phase);

        const t = v * 0.5 + 0.5;
        const [r, g, b] = rampColor(t, fg);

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
