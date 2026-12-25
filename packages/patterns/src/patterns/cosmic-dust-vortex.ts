/**
 * cosmic-dust-vortex.ts — swirling cosmic dust vortex (animated GLSL pattern)
 *
 * GLSL Animated Patterns — batch basic-176 (glow-liquid-cosmic, epic pgen#2958).
 *
 * fbm dust whose sample space is angularly twisted by a radius-dependent swirl
 * about the canvas center, so the dust spirals into a vortex. A modulatable
 * `swirlPhase` rotates the whole field so the vortex turns. A rich fg ramp
 * colours the dust over a dark bg. The shader contains NO time math —
 * `swirlPhase` is host-resolved per frame.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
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

const PATTERN_NAME = 'cosmic-dust-vortex';
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Dust scale. Seed-randomized (GPU reads default + u_seed).
  { type: 'slider', key: 'scale', label: 'Scale', min: 1, max: 6, step: 0.1, defaultValue: 3.2 },
  // Swirl strength — how tightly the dust spirals toward center.
  { type: 'slider', key: 'swirl', label: 'Swirl', min: 0, max: 8, step: 0.1, defaultValue: 4 },
  // fbm octave count.
  { type: 'slider', key: 'octaves', label: 'Octaves', min: 2, max: 7, step: 0.1, defaultValue: 5 },
  // MOTION param — neutral 0; driven by the default sawtooth LFO below.
  { type: 'slider', key: 'swirlPhase', label: 'Swirl Phase', min: -6.2832, max: 6.2832, step: 0.001, defaultValue: 0 },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  swirlPhase: {
    paramKey: 'swirlPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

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

// scheme-mode: cyclic — rich fg ramp dust over dark bg
export const cosmicDustVortex: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Cosmic Dust Vortex',
  description: 'Cosmic dust spiralling into a slowly turning vortex',
  paramDefs,
  defaultModulations,
  animatable: { defaultDurationMs: 6000, defaultFps: 30, loopable: true },
  perfScore: {
    reference: { isolated_p75_ms: 0.3, composite_4_p75_ms: 0.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./cosmic-dust-vortex.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      return {
        u_scale: getParam(options, paramDefs, 'scale'),
        u_swirl: getParam(options, paramDefs, 'swirl'),
        u_octaves: getParam(options, paramDefs, 'octaves'),
        u_swirlPhase: getParam(options, paramDefs, 'swirlPhase'),
        u_granularity: granularity,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    // Seed-randomize every static (non-motion-offset) key. `swirlPhase` is
    // excluded automatically (symmetric motion-offset slider, default 0).
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);
    const bgRgb = hexToRgb(bg) as [number, number, number];
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);

    const granularity = getParam(options, paramDefs, 'granularity');
    const scale = getParam(options, paramDefs, 'scale');
    const swirl = getParam(options, paramDefs, 'swirl');
    const octaves = getParam(options, paramDefs, 'octaves');
    const swirlPhase = getParam(options, paramDefs, 'swirlPhase');
    const seedPhase = rand() * TWO_PI;

    const noise = createNoise2D(rand);
    const k = (scale * 1.5) / granularity;
    const minDim = Math.min(width, height);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const step = Math.max(1, Math.round(minDim / 600));

    for (let y = 0; y < height; y += step) {
      const py0 = (y - height / 2) / minDim;
      for (let x = 0; x < width; x += step) {
        const px0 = (x - width / 2) / minDim;
        const r = Math.sqrt(px0 * px0 + py0 * py0);
        // Radius-dependent swirl + global phase rotation → turning vortex.
        const ang = Math.atan2(py0, px0) + swirl * r + swirlPhase;
        const sx = Math.cos(ang) * r * k + seedPhase;
        const sy = Math.sin(ang) * r * k;
        let dust = fbm(noise, sx, sy, octaves);
        dust = dust * 0.5 + 0.5;
        // Brighten toward the eye of the vortex.
        let dens = Math.min(1, dust * (1.3 - Math.min(1, r)));
        dens = Math.max(0, dens);
        const t = dust + r * 0.5;
        const [cr, cg, cb] = rampColor(t, fg);
        const rr = Math.round(bgRgb[0] + (cr - bgRgb[0]) * dens);
        const gg = Math.round(bgRgb[1] + (cg - bgRgb[1]) * dens);
        const bb = Math.round(bgRgb[2] + (cb - bgRgb[2]) * dens);

        for (let yy = 0; yy < step && y + yy < height; yy++) {
          for (let xx = 0; xx < step && x + xx < width; xx++) {
            const idx = ((y + yy) * width + (x + xx)) * 4;
            data[idx] = rr;
            data[idx + 1] = gg;
            data[idx + 2] = bb;
            data[idx + 3] = 255;
          }
        }
      }
    }
    ctx.putImageData(imageData, 0, 0);
  },
};
