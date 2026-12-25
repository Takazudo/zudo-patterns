/**
 * solar-flare-corona.ts — radial solar corona flare (animated GLSL pattern)
 *
 * GLSL Animated Patterns — batch basic-176 (glow-liquid-cosmic, epic pgen#2958).
 *
 * A central solar disc with an fbm-perturbed corona radiating outward. The
 * corona's angular noise is rotated by a modulatable `flarePhase` so the flares
 * lick and swirl around the disc. A rich fg ramp colours the hot plasma over a
 * dark bg. The shader contains NO time math — `flarePhase` is host-resolved.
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

const PATTERN_NAME = 'solar-flare-corona';
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Corona noise scale. Seed-randomized (GPU reads default + u_seed).
  { type: 'slider', key: 'scale', label: 'Scale', min: 1, max: 6, step: 0.1, defaultValue: 3.0 },
  // Disc radius (fraction of short edge).
  { type: 'slider', key: 'discRadius', label: 'Disc Radius', min: 0.05, max: 0.5, step: 0.01, defaultValue: 0.22 },
  // Flare reach — how far the corona extends past the disc.
  { type: 'slider', key: 'reach', label: 'Reach', min: 0.5, max: 4, step: 0.05, defaultValue: 1.6 },
  // MOTION param — neutral 0; driven by the default sawtooth LFO below.
  { type: 'slider', key: 'flarePhase', label: 'Flare Phase', min: -6.2832, max: 6.2832, step: 0.001, defaultValue: 0 },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  flarePhase: {
    paramKey: 'flarePhase',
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

// scheme-mode: cyclic — rich fg ramp corona over dark bg
export const solarFlareCorona: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Solar Flare Corona',
  description: 'A blazing solar disc with an fbm corona of flares swirling outward',
  paramDefs,
  defaultModulations,
  animatable: { defaultDurationMs: 6000, defaultFps: 30, loopable: true },
  perfScore: {
    reference: { isolated_p75_ms: 0.3, composite_4_p75_ms: 0.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./solar-flare-corona.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      return {
        u_scale: getParam(options, paramDefs, 'scale'),
        u_discRadius: getParam(options, paramDefs, 'discRadius'),
        u_reach: getParam(options, paramDefs, 'reach'),
        u_flarePhase: getParam(options, paramDefs, 'flarePhase'),
        u_granularity: granularity,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    // Seed-randomize every static (non-motion-offset) key. `flarePhase` is
    // excluded automatically (symmetric motion-offset slider, default 0).
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);
    const bgRgb = hexToRgb(bg) as [number, number, number];
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);

    const granularity = getParam(options, paramDefs, 'granularity');
    const scale = getParam(options, paramDefs, 'scale');
    const discRadius = getParam(options, paramDefs, 'discRadius');
    const reach = getParam(options, paramDefs, 'reach');
    const flarePhase = getParam(options, paramDefs, 'flarePhase');
    const seedPhase = rand() * TWO_PI;

    const noise = createNoise2D(rand);
    const k = (scale * 3.0) / granularity;
    const minDim = Math.min(width, height);
    const ca = Math.cos(flarePhase);
    const sa = Math.sin(flarePhase);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const step = Math.max(1, Math.round(minDim / 600));

    for (let y = 0; y < height; y += step) {
      const py = (y / minDim - 0.5 * height / minDim);
      for (let x = 0; x < width; x += step) {
        const px = (x / minDim - 0.5 * width / minDim);
        const dist = Math.sqrt(px * px + py * py);
        // Sample corona noise in a rotating polar-ish frame.
        const sx = (px * ca - py * sa) * k + seedPhase;
        const sy = (px * sa + py * ca) * k;
        let n = fbm(noise, sx, sy, 4);
        n = n * 0.5 + 0.5;
        // Radial falloff past the disc, perturbed by corona noise.
        const edge = discRadius + n * reach * discRadius;
        let dens = 1 - Math.min(1, dist / Math.max(0.0001, edge));
        dens = Math.max(0, dens);
        dens = dens * dens;
        const t = n + dist; // colour cooler toward the rim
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
