/**
 * nebula-veil-drift.ts — drifting nebula veil (animated GLSL pattern)
 *
 * GLSL Animated Patterns — batch basic-176 (glow-liquid-cosmic, epic pgen#2958).
 *
 * Multi-octave fbm cloud whose sample space is TRANSLATED (drifted) by a
 * modulatable `driftPhase` along a fixed diagonal, with a ridged second fbm
 * layer painting bright veil filaments. A rich fg ramp colours the cloud over a
 * dark bg. The shader contains NO time math — `driftPhase` is host-resolved.
 *
 * Mirrors the nebula.ts authoring template (linear-space ramp on GPU, sRGB-byte
 * lerp on CPU; visually matching).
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

const PATTERN_NAME = 'nebula-veil-drift';
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Cloud scale. Seed-randomized (GPU reads default + u_seed for variety).
  { type: 'slider', key: 'scale', label: 'Scale', min: 1, max: 6, step: 0.1, defaultValue: 3.0 },
  // fbm octave count (cloud richness).
  { type: 'slider', key: 'octaves', label: 'Octaves', min: 2, max: 7, step: 0.1, defaultValue: 5 },
  // Veil filament intensity (second ridged fbm layer weight).
  { type: 'slider', key: 'veil', label: 'Veil', min: 0, max: 1.5, step: 0.01, defaultValue: 0.85 },
  // MOTION param — neutral 0; driven by the default sawtooth LFO below.
  { type: 'slider', key: 'driftPhase', label: 'Drift Phase', min: -6.2832, max: 6.2832, step: 0.001, defaultValue: 0 },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

/** Cyclic colour ramp over the 7 fg colours (sRGB-byte lerp — frag blends linear). */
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

// scheme-mode: cyclic — rich fg ramp veil over dark bg
export const nebulaVeilDrift: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Nebula Veil Drift',
  description: 'A cosmic gas veil drifting diagonally, laced with bright ridged filaments',
  paramDefs,
  defaultModulations,
  animatable: { defaultDurationMs: 6000, defaultFps: 30, loopable: true },
  perfScore: {
    reference: { isolated_p75_ms: 0.3, composite_4_p75_ms: 0.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./nebula-veil-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      return {
        u_scale: getParam(options, paramDefs, 'scale'),
        u_octaves: getParam(options, paramDefs, 'octaves'),
        u_veil: getParam(options, paramDefs, 'veil'),
        u_driftPhase: getParam(options, paramDefs, 'driftPhase'),
        u_granularity: granularity,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    // Seed-randomize every static (non-motion-offset) key. `driftPhase` is
    // excluded automatically (symmetric motion-offset slider, default 0).
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);
    const bgRgb = hexToRgb(bg) as [number, number, number];
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);

    const granularity = getParam(options, paramDefs, 'granularity');
    const scale = getParam(options, paramDefs, 'scale');
    const octaves = getParam(options, paramDefs, 'octaves');
    const veil = getParam(options, paramDefs, 'veil');
    const driftPhase = getParam(options, paramDefs, 'driftPhase');
    const seedPhase = rand() * TWO_PI; // per-seed offset (GPU mirror: u_seed * 2π)

    const noise = createNoise2D(rand);
    const k = (scale * 1.5) / granularity;
    const minDim = Math.min(width, height);

    // Drift = diagonal translation of the sample space by phase → seamless loop.
    const dphase = (driftPhase / TWO_PI) * scale;

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const step = Math.max(1, Math.round(minDim / 600));

    for (let y = 0; y < height; y += step) {
      const py0 = (y / minDim - 0.5) * k;
      for (let x = 0; x < width; x += step) {
        const px0 = (x / minDim - 0.5) * k;
        const px = px0 + dphase + seedPhase;
        const py = py0 + dphase * 0.6;
        let cloud = fbm(noise, px, py, octaves);
        cloud = cloud * 0.5 + 0.5;
        const fil = Math.abs(fbm(noise, px * 2.1 + 5.0, py * 2.1 - 9.0, 4));
        const filament = Math.pow(1 - fil, 4) * veil;
        let dens = Math.min(1, cloud + filament);
        dens = dens * dens;
        const t = cloud + filament * 0.5;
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
