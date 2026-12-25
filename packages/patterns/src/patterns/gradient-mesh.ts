import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, hexToRgb, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'gradient-mesh';
const TWO_PI = Math.PI * 2;

/**
 * Animated GLSL pattern: a soft flowing gradient mesh. Four fg-colour anchors
 * near the corners orbit on small circles driven by the motion `phase`; each
 * pixel is an inverse-distance weighted blend of them. The orbits are circles
 * parameterised by phase (sawtooth 0→2π) so the loop is seamless. Same
 * authoring template as plasma.ts.
 */
const paramDefs: ParamDef[] = [
  // Anchor inset from corners. Seed-randomized for per-seed variety on the CPU
  // path (the GPU reads its default — documented delta in gradient-mesh.frag).
  { type: 'slider', key: 'spread', label: 'Spread', min: 0, max: 1, step: 0.02, defaultValue: 0.4 },
  // Orbit radius — how far the anchors drift.
  { type: 'slider', key: 'orbit', label: 'Orbit', min: 0, max: 1, step: 0.02, defaultValue: 0.5 },
  // Inverse-distance falloff exponent — higher = sharper colour pools.
  { type: 'slider', key: 'falloff', label: 'Falloff', min: 0, max: 1, step: 0.02, defaultValue: 0.4, advanced: true },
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

// sRGB <-> linear, mirroring palette.glsl for gamma-correct blending parity.
function srgbToLinear(c: number): number {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}
function linearToSrgb(c: number): number {
  const x = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(Math.max(0, Math.min(1, x)) * 255);
}

// scheme-mode: cyclic
export const gradientMesh: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Gradient Mesh',
  description: 'Four soft pools of colour bleeding into one another across a smooth, glowing gradient haze',
  paramDefs,
  defaultModulations,
  animatable: { defaultDurationMs: 6000, defaultFps: 30, loopable: true },
  perfScore: {
    reference: { isolated_p75_ms: 0.3, composite_4_p75_ms: 0.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./gradient-mesh.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      return {
        u_spread: getParam(options, paramDefs, 'spread'),
        u_orbit: getParam(options, paramDefs, 'orbit'),
        u_falloff: getParam(options, paramDefs, 'falloff'),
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
    const spread = getParam(options, paramDefs, 'spread');
    const orbit = getParam(options, paramDefs, 'orbit');
    const falloff = getParam(options, paramDefs, 'falloff');
    const phase = getParam(options, paramDefs, 'phase');
    const seedAngle = rand() * TWO_PI; // per-seed offset (GPU mirror: u_seed * 2π)

    const inset = 0.1 + (0.4 - 0.1) * spread;
    const orbitR = (orbit * 0.15) / granularity;
    const e = 1 + falloff * 3;

    // Base anchors near the four corners.
    const bases: [number, number][] = [
      [inset, inset],
      [1 - inset, inset],
      [1 - inset, 1 - inset],
      [inset, 1 - inset],
    ];
    // Anchor colours = fg slots 1..4 → fg array indices 0..3, in linear space.
    const cols = [0, 1, 2, 3].map((i) => {
      const c = fg[i];
      return [srgbToLinear(c[0]), srgbToLinear(c[1]), srgbToLinear(c[2])];
    });
    const quarter = Math.PI / 2;

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    // Adaptive step: bigger canvases use bigger blocks to stay cheap on the CPU.
    const step = Math.max(1, Math.round(Math.min(width, height) / 600));

    for (let y = 0; y < height; y += step) {
      const v = y / height;
      for (let x = 0; x < width; x += step) {
        const u = x / width;

        let lr = 0, lg = 0, lb = 0, wsum = 0;
        for (let i = 0; i < 4; i++) {
          const ang = phase + seedAngle + i * quarter;
          const ax = bases[i][0] + orbitR * Math.cos(ang);
          const ay = bases[i][1] + orbitR * Math.sin(ang);
          const dx = u - ax;
          const dy = v - ay;
          const dist = Math.sqrt(dx * dx + dy * dy);
          const w = 1 / (Math.pow(dist, e) + 1e-3);
          lr += cols[i][0] * w;
          lg += cols[i][1] * w;
          lb += cols[i][2] * w;
          wsum += w;
        }
        const r = linearToSrgb(lr / wsum);
        const g = linearToSrgb(lg / wsum);
        const b = linearToSrgb(lb / wsum);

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
