import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, hexToRgb, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'triangle-weave';
const TWO_PI = Math.PI * 2;

/**
 * Animated GLSL pattern: a triangular grid (skewed coords yield tri cells)
 * where each triangle's colour cycles through the fg ramp driven by
 * sin(phase + triId), giving a shimmering woven look.
 *
 * Follows the animated-GLSL pack template (see plasma.ts): one granularity
 * knob, look sliders, exactly one modulatable MOTION param (`phase`) driven by
 * a default sawtooth LFO, a gpu module mirroring the CPU generate() math, and
 * animatable + perfScore metadata.
 */
const paramDefs: ParamDef[] = [
  // Triangle cell size in px. Seed-randomized for per-seed variety on the CPU
  // path (the GPU reads its default — documented delta in triangle-weave.frag).
  { type: 'slider', key: 'triPx', label: 'Tri Size', min: 24, max: 100, step: 1, defaultValue: 52 },
  // Shimmer amplitude — how far each triangle's colour swings across the ramp.
  { type: 'slider', key: 'shimmer', label: 'Shimmer', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  // Base offset into the fg ramp.
  { type: 'slider', key: 'colorIndex', label: 'Color', min: 0, max: 6, step: 1, defaultValue: 0, advanced: true },
  // MOTION param — neutral 0; driven by the default sawtooth LFO below.
  { type: 'slider', key: 'phase', label: 'Phase', min: -6.2832, max: 6.2832, step: 0.001, defaultValue: 0 },
  // Granularity (zoom) knob. Seed-randomizes like any slider (pgen#3474); the
  // granularity:true flag now marks only the zoom-knob identity (render-path
  // oversample compensation), not a randomization exclusion.
  granularityParam(),
];

// One full sawtooth sweep of phase across [0, 2π) per loop = seamless shimmer.
const defaultModulations: Record<string, ParamModulation> = {
  phase: {
    paramKey: 'phase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

/** Cyclic colour ramp over the 7 fg colours (sRGB-byte lerp — see frag delta #2). */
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
export const triangleWeave: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Triangle Weave',
  description: 'Triangular grid whose tiles gradually shift in color, giving a woven, shimmering surface',
  paramDefs,
  defaultModulations,
  animatable: { defaultDurationMs: 6000, defaultFps: 30, loopable: true },
  perfScore: {
    reference: { isolated_p75_ms: 0.3, composite_4_p75_ms: 0.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./triangle-weave.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      return {
        u_triPx: getParam(options, paramDefs, 'triPx'),
        u_shimmer: getParam(options, paramDefs, 'shimmer'),
        u_colorIndex: getParam(options, paramDefs, 'colorIndex'),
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
    const triPx = getParam(options, paramDefs, 'triPx');
    const shimmer = getParam(options, paramDefs, 'shimmer');
    const colorIndex = Math.floor(getParam(options, paramDefs, 'colorIndex')) % 7;
    const phase = getParam(options, paramDefs, 'phase');
    const seedPhase = rand() * TWO_PI; // per-seed offset (GPU mirror: u_seed * 2π)

    const cs = Math.max(2, triPx * granularity);

    // Granularity Root Point — anchor the triangular lattice about the canvas CENTER
    // (see pattern-spec §"Granularity Root Point"). granularity multiplies the cell size
    // cs, so the lattice coordinate scale is 1/cs (granularity in the denominator). Recenter
    // the pre-skew lattice coord about the pixel center so the central triangle stays fixed
    // as cs grows: p = (screen − c)/cs + c/triPx. At granularity=1, cs == triPx and this
    // collapses to screen/cs exactly (identity-at-1). Mirrored float-for-float in the .frag.
    const cxPix = width * 0.5;
    const cyPix = height * 0.5;

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    // Adaptive step: bigger canvases use bigger blocks to stay cheap on the CPU.
    const step = Math.max(1, Math.round(Math.min(width, height) / 600));

    // Cheap stable per-cell hash (visually mirrors GPU hash21).
    const cellHash = (ix: number, iy: number): number => {
      const s = Math.sin((ix * 127.1 + iy * 311.7 + seedPhase) * 1.0) * 43758.5453;
      return s - Math.floor(s);
    };

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        // Skewed/sheared lattice → triangular tiling (matches frag). The lattice coord is
        // recentered about the canvas center BEFORE the shear (granularity root point).
        let px = (x - cxPix) / cs + cxPix / triPx;
        const py = (y - cyPix) / cs + cyPix / triPx;
        px += py * 0.5;
        const cellX = Math.floor(px);
        const cellY = Math.floor(py);
        const lx = px - cellX;
        const ly = py - cellY;

        const tri = lx + ly < 1 ? 0 : 1;
        const triId = cellHash(cellX + tri * 0.5, cellY) * 7;

        const t = (colorIndex + triId + shimmer * 3.5 * Math.sin(phase + triId)) / 7;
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
