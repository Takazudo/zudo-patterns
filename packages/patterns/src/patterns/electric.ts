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

const PATTERN_NAME = 'electric';
const TWO_PI = Math.PI * 2;

/**
 * Animated GLSL pattern: branchy electric arcs. The glow is
 * `pow(intensity / abs(ridged_fbm), p)` so it concentrates at the zero-crossings
 * of a ridged fbm field — thin filament cores. The fbm sample coord is ROTATED
 * about the center by `phase`, so the filaments writhe; a 0 → 2π sweep returns
 * to the start orientation for a seamless loop. Hot fg core, darker fg edges,
 * near-black bg.
 */
const paramDefs: ParamDef[] = [
  // Spatial scale of the field. Seed-randomized for per-seed variety on the CPU
  // path (the GPU reads its default — documented delta in electric.frag).
  { type: 'slider', key: 'scale', label: 'Scale', min: 1, max: 6, step: 0.1, defaultValue: 3 },
  // Glow amplitude (brightness / thickness of the arcs).
  { type: 'slider', key: 'intensity', label: 'Intensity', min: 0.005, max: 0.08, step: 0.001, defaultValue: 0.025 },
  // Glow falloff exponent.
  { type: 'slider', key: 'sharpness', label: 'Sharpness', min: 0.8, max: 2.5, step: 0.05, defaultValue: 1.4 },
  // MOTION param — neutral 0; driven by the default sawtooth LFO below.
  { type: 'slider', key: 'phase', label: 'Phase', min: -6.2832, max: 6.2832, step: 0.001, defaultValue: 0 },
  // Granularity (zoom) knob. Seed-randomizes like any slider (pgen#3474); the
  // granularity:true flag now marks only the zoom-knob identity (render-path
  // oversample compensation), not a randomization exclusion.
  granularityParam(),
];

// One full sawtooth sweep of phase across [0, 2π) per loop = seamless writhe.
const defaultModulations: Record<string, ParamModulation> = {
  phase: {
    paramKey: 'phase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: cyclic
export const electric: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Electric',
  description: 'Writhing branchy electric arcs glowing along ridged-noise filaments',
  paramDefs,
  defaultModulations,
  animatable: { defaultDurationMs: 6000, defaultFps: 30, loopable: true },
  perfScore: {
    reference: { isolated_p75_ms: 0.3, composite_4_p75_ms: 0.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./electric.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      return {
        u_scale: getParam(options, paramDefs, 'scale'),
        u_intensity: getParam(options, paramDefs, 'intensity'),
        u_sharpness: getParam(options, paramDefs, 'sharpness'),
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
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);

    const granularity = getParam(options, paramDefs, 'granularity');
    const scale = getParam(options, paramDefs, 'scale');
    const intensity = getParam(options, paramDefs, 'intensity');
    const sharpness = getParam(options, paramDefs, 'sharpness');
    const phase = getParam(options, paramDefs, 'phase');
    const seedPhase = rand() * TWO_PI; // per-seed offset (GPU mirror: u_seed * 2π)
    const seedN = seedPhase / TWO_PI; // u_seed equivalent in [0,1)

    // Seeded simplex noise (CPU twin of the GPU simplexNoise2D used by fbm).
    const noise = createNoise2D(rand);

    // bg slot 0, fg[0] = core, fg[1] = edge. Mirror frag's paletteRGB(0/1/2):
    // GPU slot 0 = bg, slot 1 = first fg, slot 2 = second fg. `bg` is the
    // getRole-resolved hex from setupPatternColors, not palette[0] directly —
    // the cyclic GPU resolver binds slot 0 from getRole too (pgen#4404 review fix).
    const bgRgb = hexToRgb(bg) as [number, number, number];
    const core = fg[0];
    const edge = fg[1];

    const cx = width / 2;
    const cy = height / 2;
    const ca = Math.cos(phase);
    const sa = Math.sin(phase);

    const smoothstep = (e0: number, e1: number, x: number): number => {
      const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    };

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    // Adaptive step: bigger canvases use bigger blocks to stay cheap on the CPU.
    const step = Math.max(1, Math.round(Math.min(width, height) / 600));

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        // Normalized centered coord, scaled by scale/granularity.
        const px = ((x - cx) / height) * (scale / granularity) * 3;
        const py = ((y - cy) / height) * (scale / granularity) * 3;
        // Rotate the sample about the center by phase, then add seed offset.
        // Matches GPU mat2(ca, sa, -sa, ca) * p (column-major):
        //   (ca*px - sa*py, sa*px + ca*py)
        const sx = ca * px - sa * py + seedN * 13;
        const sy = sa * px + ca * py + seedN * 7;

        const n = fbm(noise, sx, sy, 4);
        let ridged = Math.abs(n);
        if (ridged < 1e-3) ridged = 1e-3;

        let glow = Math.pow(intensity / ridged, sharpness);
        glow = Math.max(0, Math.min(1, glow));

        const e = smoothstep(0, 0.6, glow);
        const k = smoothstep(0.6, 1, glow);

        // mix(bg, edge, e) then mix(prev, core, k)
        let r = bgRgb[0] + (edge[0] - bgRgb[0]) * e;
        let g = bgRgb[1] + (edge[1] - bgRgb[1]) * e;
        let b = bgRgb[2] + (edge[2] - bgRgb[2]) * e;
        r = r + (core[0] - r) * k;
        g = g + (core[1] - g) * k;
        b = b + (core[2] - b) * k;

        const R = Math.round(r);
        const G = Math.round(g);
        const B = Math.round(b);
        for (let yy = 0; yy < step && y + yy < height; yy++) {
          for (let xx = 0; xx < step && x + xx < width; xx++) {
            const idx = ((y + yy) * width + (x + xx)) * 4;
            data[idx] = R;
            data[idx + 1] = G;
            data[idx + 2] = B;
            data[idx + 3] = 255;
          }
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
