import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, hexToRgb, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'rotating-squares';
const TWO_PI = Math.PI * 2;

/**
 * Animated GLSL pattern: a grid of squares, each rotated by phase + a per-cell
 * hash offset, rendered via rotated local coords + a box SDF. Squares paint in
 * a fg colour over the bg, giving a staggered spinning shimmer.
 *
 * Follows the animated-GLSL pack template (see plasma.ts): one granularity
 * knob, look sliders, exactly one modulatable MOTION param (`phase`) driven by
 * a default sawtooth LFO, a gpu module mirroring the CPU generate() math, and
 * animatable + perfScore metadata.
 */
const paramDefs: ParamDef[] = [
  // Cell size in px. Seed-randomized for per-seed variety on the CPU path
  // (the GPU reads its default — documented delta in rotating-squares.frag).
  { type: 'slider', key: 'cellPx', label: 'Cell Size', min: 24, max: 100, step: 1, defaultValue: 54 },
  // Square half-size as a fraction of the cell.
  { type: 'slider', key: 'sizeFrac', label: 'Square Size', min: 0.1, max: 0.5, step: 0.01, defaultValue: 0.32 },
  // Base fg colour offset for the squares.
  { type: 'slider', key: 'colorIndex', label: 'Color', min: 0, max: 6, step: 1, defaultValue: 0, advanced: true },
  // MOTION param — neutral 0; driven by the default sawtooth LFO below.
  { type: 'slider', key: 'phase', label: 'Phase', min: -6.2832, max: 6.2832, step: 0.001, defaultValue: 0 },
  // Granularity (zoom) knob. Seed-randomizes like any slider (pgen#3474); the
  // granularity:true flag now marks only the zoom-knob identity (render-path
  // oversample compensation), not a randomization exclusion.
  granularityParam(),
];

// One full sawtooth sweep of phase across [0, 2π) per loop = seamless spin.
const defaultModulations: Record<string, ParamModulation> = {
  phase: {
    paramKey: 'phase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: cyclic
export const rotatingSquares: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Rotating Squares',
  description: 'Grid of squares each spinning by a per-cell rotation offset plus the motion phase',
  paramDefs,
  defaultModulations,
  animatable: { defaultDurationMs: 6000, defaultFps: 30, loopable: true },
  perfScore: {
    reference: { isolated_p75_ms: 0.3, composite_4_p75_ms: 0.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./rotating-squares.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellPx = getParam(options, paramDefs, 'cellPx');
      return {
        u_cellPx: cellPx,
        u_sizeFrac: getParam(options, paramDefs, 'sizeFrac'),
        u_colorIndex: getParam(options, paramDefs, 'colorIndex'),
        u_phase: getParam(options, paramDefs, 'phase'),
        u_granularity: granularity,
        // Grid-phase centering in the .frag uses only the folded cell size cs; no
        // separate base-scale uniform needed for grid-loop centering.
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
    const bgRgb = hexToRgb(bg) as [number, number, number];

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellPx = getParam(options, paramDefs, 'cellPx');
    const sizeFrac = getParam(options, paramDefs, 'sizeFrac');
    const colorIndex = Math.floor(getParam(options, paramDefs, 'colorIndex')) % 7;
    const phase = getParam(options, paramDefs, 'phase');
    const seedPhase = rand() * TWO_PI; // per-seed offset (GPU mirror: u_seed * 2π)

    // Granularity zoom anchored about the canvas CENTER via centeredGridOrigin
    // — see pattern-spec §"Granularity Root Point". Identity-at-1: both
    // render(default g=1) and render({granularity:1}) use the same cs → same o.
    const cs = Math.max(2, cellPx * granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cs);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    // Adaptive step: bigger canvases use bigger blocks to stay cheap on the CPU.
    const step = Math.max(1, Math.round(Math.min(width, height) / 600));

    // box SDF helper (matches boxSDF in the frag).
    const boxSDF = (px: number, py: number, b: number): number => {
      const dx = Math.abs(px) - b;
      const dy = Math.abs(py) - b;
      const ox = Math.max(dx, 0);
      const oy = Math.max(dy, 0);
      return Math.hypot(ox, oy) + Math.min(Math.max(dx, dy), 0);
    };

    // Cheap stable per-cell hash (visually mirrors GPU hash21).
    const cellHash = (ix: number, iy: number): number => {
      const s = Math.sin((ix * 127.1 + iy * 311.7 + seedPhase) * 1.0) * 43758.5453;
      return s - Math.floor(s);
    };

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        // ox/oy shift the grid so the nearest cell boundary to the canvas center
        // lands on it (center-root fix).
        const cellX = Math.floor((x + ox) / cs);
        const cellY = Math.floor((y + oy) / cs);
        const lx = (x + ox) / cs - cellX - 0.5;
        const ly = (y + oy) / cs - cellY - 0.5;

        const h = cellHash(cellX, cellY);
        const ang = phase + h * TWO_PI;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const rx = ca * lx - sa * ly;
        const ry = sa * lx + ca * ly;

        const sd = boxSDF(rx, ry, sizeFrac);
        const inside = sd <= 0 ? 1 : 0;

        const ci = (colorIndex + Math.floor(h * 7)) % 7;
        const fgc = fg[ci];

        const r = bgRgb[0] + (fgc[0] - bgRgb[0]) * inside;
        const g = bgRgb[1] + (fgc[1] - bgRgb[1]) * inside;
        const b = bgRgb[2] + (fgc[2] - bgRgb[2]) * inside;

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
