/**
 * aurora-borealis-waves.ts — undulating aurora curtains (animated GLSL pattern)
 *
 * GLSL Animated Patterns — batch basic-176 (glow-liquid-cosmic, epic pgen#2958).
 *
 * Vertical aurora curtains: an fbm field stretched vertically so it reads as
 * hanging light-sheets, with a curtain-height envelope brightest near the top.
 * A modulatable `wavePhase` advects the curtains horizontally so they ripple
 * across the sky. A rich fg ramp colours the glow over a dark bg. The shader
 * contains NO time math — `wavePhase` is host-resolved per frame.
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

const PATTERN_NAME = 'aurora-borealis-waves';
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Curtain scale. Seed-randomized (GPU reads default + u_seed for variety).
  { type: 'slider', key: 'scale', label: 'Scale', min: 1, max: 6, step: 0.1, defaultValue: 2.4 },
  // Vertical stretch — how tall/sheet-like the curtains are.
  { type: 'slider', key: 'stretch', label: 'Stretch', min: 1, max: 6, step: 0.1, defaultValue: 3.0 },
  // fbm octave count.
  { type: 'slider', key: 'octaves', label: 'Octaves', min: 2, max: 7, step: 0.1, defaultValue: 5 },
  // MOTION param — neutral 0; driven by the default sawtooth LFO below.
  { type: 'slider', key: 'wavePhase', label: 'Wave Phase', min: -6.2832, max: 6.2832, step: 0.001, defaultValue: 0 },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  wavePhase: {
    paramKey: 'wavePhase',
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

// scheme-mode: cyclic — rich fg ramp curtains over dark bg
export const auroraBorealisWaves: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Aurora Borealis Waves',
  description: 'Undulating vertical aurora curtains rippling across a dark sky',
  paramDefs,
  defaultModulations,
  animatable: { defaultDurationMs: 6000, defaultFps: 30, loopable: true },
  perfScore: {
    reference: { isolated_p75_ms: 0.3, composite_4_p75_ms: 0.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./aurora-borealis-waves.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      return {
        u_scale: getParam(options, paramDefs, 'scale'),
        u_stretch: getParam(options, paramDefs, 'stretch'),
        u_octaves: getParam(options, paramDefs, 'octaves'),
        u_wavePhase: getParam(options, paramDefs, 'wavePhase'),
        u_granularity: granularity,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    // Seed-randomize every static (non-motion-offset) key. `wavePhase` is
    // excluded automatically (symmetric motion-offset slider, default 0).
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);
    const bgRgb = hexToRgb(bg) as [number, number, number];
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);

    const granularity = getParam(options, paramDefs, 'granularity');
    const scale = getParam(options, paramDefs, 'scale');
    const stretch = getParam(options, paramDefs, 'stretch');
    const octaves = getParam(options, paramDefs, 'octaves');
    const wavePhase = getParam(options, paramDefs, 'wavePhase');
    const seedPhase = rand() * TWO_PI;

    const noise = createNoise2D(rand);
    const k = (scale * 1.5) / granularity;
    const minDim = Math.min(width, height);
    const xphase = (wavePhase / TWO_PI) * scale;

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const step = Math.max(1, Math.round(minDim / 600));

    for (let y = 0; y < height; y += step) {
      const v = y / height; // 0 top → 1 bottom
      const py0 = (y / minDim - 0.5) * (k / stretch);
      // Curtain envelope — brightest near the top, fading downward.
      const env = Math.max(0, 1 - v) * Math.max(0, 1 - v);
      for (let x = 0; x < width; x += step) {
        const px0 = (x / minDim - 0.5) * k;
        const px = px0 + xphase + seedPhase;
        const py = py0;
        let curtain = fbm(noise, px, py, octaves);
        curtain = curtain * 0.5 + 0.5;
        // Ridged sheet emphasis for crisp curtain edges.
        const sheet = Math.pow(curtain, 2);
        let dens = Math.min(1, sheet * env * 2.2);
        const t = curtain + xphase * 0.1;
        const [cr, cg, cb] = rampColor(t, fg);
        const r = Math.round(bgRgb[0] + (cr - bgRgb[0]) * dens);
        const g = Math.round(bgRgb[1] + (cg - bgRgb[1]) * dens);
        const b = Math.round(bgRgb[2] + (cb - bgRgb[2]) * dens);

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
