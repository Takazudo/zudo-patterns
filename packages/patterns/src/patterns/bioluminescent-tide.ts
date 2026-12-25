/**
 * bioluminescent-tide.ts — glowing bioluminescent tide (animated GLSL pattern)
 *
 * GLSL Animated Patterns — batch basic-176 (glow-liquid-cosmic, epic pgen#2958).
 *
 * fbm tide field thresholded into soft glowing blooms (like plankton lighting up
 * in a dark sea), drifting horizontally as the modulatable `tidePhase` advects
 * the field. A rich fg ramp colours the glow over a dark bg, intensity squared
 * so dim areas fall to the deep-sea bg. The shader contains NO time math —
 * `tidePhase` is host-resolved per frame.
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

const PATTERN_NAME = 'bioluminescent-tide';
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Tide scale. Seed-randomized (GPU reads default + u_seed).
  { type: 'slider', key: 'scale', label: 'Scale', min: 1, max: 6, step: 0.1, defaultValue: 3.5 },
  // Bloom threshold — only field values above this glow. Higher = sparser blooms.
  { type: 'slider', key: 'threshold', label: 'Threshold', min: 0.2, max: 0.8, step: 0.01, defaultValue: 0.55 },
  // Glow softness — falloff width above the threshold.
  { type: 'slider', key: 'softness', label: 'Softness', min: 0.05, max: 0.5, step: 0.01, defaultValue: 0.25 },
  // MOTION param — neutral 0; driven by the default sawtooth LFO below.
  { type: 'slider', key: 'tidePhase', label: 'Tide Phase', min: -6.2832, max: 6.2832, step: 0.001, defaultValue: 0 },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  tidePhase: {
    paramKey: 'tidePhase',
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

/** Smoothstep mirror of GLSL smoothstep for CPU parity. */
function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// scheme-mode: cyclic — rich fg ramp blooms over dark bg
export const bioluminescentTide: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Bioluminescent Tide',
  description: 'Glowing plankton blooms drifting through a dark sea',
  paramDefs,
  defaultModulations,
  animatable: { defaultDurationMs: 6000, defaultFps: 30, loopable: true },
  perfScore: {
    reference: { isolated_p75_ms: 0.3, composite_4_p75_ms: 0.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./bioluminescent-tide.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      return {
        u_scale: getParam(options, paramDefs, 'scale'),
        u_threshold: getParam(options, paramDefs, 'threshold'),
        u_softness: getParam(options, paramDefs, 'softness'),
        u_tidePhase: getParam(options, paramDefs, 'tidePhase'),
        u_granularity: granularity,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    // Seed-randomize every static (non-motion-offset) key. `tidePhase` is
    // excluded automatically (symmetric motion-offset slider, default 0).
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);
    const bgRgb = hexToRgb(bg) as [number, number, number];
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);

    const granularity = getParam(options, paramDefs, 'granularity');
    const scale = getParam(options, paramDefs, 'scale');
    const threshold = getParam(options, paramDefs, 'threshold');
    const softness = getParam(options, paramDefs, 'softness');
    const tidePhase = getParam(options, paramDefs, 'tidePhase');
    const seedPhase = rand() * TWO_PI;

    const noise = createNoise2D(rand);
    const k = (scale * 1.5) / granularity;
    const minDim = Math.min(width, height);
    const xphase = (tidePhase / TWO_PI) * scale;

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const step = Math.max(1, Math.round(minDim / 600));

    for (let y = 0; y < height; y += step) {
      const py0 = (y / minDim - 0.5) * k;
      for (let x = 0; x < width; x += step) {
        const px0 = (x / minDim - 0.5) * k;
        const px = px0 + xphase + seedPhase;
        const py = py0;
        let tide = fbm(noise, px, py, 5);
        tide = tide * 0.5 + 0.5;
        // Threshold into soft glowing blooms.
        const glow = smoothstep(threshold, threshold + softness, tide);
        let dens = glow * glow;
        const t = tide + xphase * 0.1;
        const [cr, cg, cb] = rampColor(t, fg);
        const r = Math.round(bgRgb[0] + (cr - bgRgb[0]) * dens);
        const g = Math.round(bgRgb[1] + (cg - bgRgb[1]) * dens);
        const b = Math.round(bgRgb[2] + (cb - bgRgb[2]) * dens);

        for (let yy = 0; yy < step && y + yy < height; yy++) {
          for (let xx = 0; xx < step && x + xx < width; xx++) {
            const idx = ((y + yy) * width + (x + xx)) * 4;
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
