import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, hexToRgb, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'lissajous-grid';
const TWO_PI = Math.PI * 2;

/**
 * Animated GLSL pattern: a grid of cells, each holding a dot that orbits a
 * Lissajous path `vec2(cos(a*phase+px), sin(b*phase+py))`. Integer frequencies
 * a, b make the orbit close over one 2π sweep, so the default sawtooth LFO on
 * `phase` produces a seamless loop. Per-cell colour comes from a cell hash.
 */
const paramDefs: ParamDef[] = [
  // Grid cell size. Seed-randomized for per-seed variety on the CPU path (the
  // GPU reads its default — documented delta in lissajous-grid.frag).
  { type: 'slider', key: 'cellSize', label: 'Cell Size', min: 24, max: 120, step: 1, defaultValue: 64 },
  // Lissajous x frequency.
  { type: 'slider', key: 'freqA', label: 'Freq A', min: 1, max: 5, step: 1, defaultValue: 3 },
  // Lissajous y frequency.
  { type: 'slider', key: 'freqB', label: 'Freq B', min: 1, max: 5, step: 1, defaultValue: 2 },
  // Dot radius as a fraction of the cell.
  { type: 'slider', key: 'dotSize', label: 'Dot Size', min: 0.05, max: 0.4, step: 0.01, defaultValue: 0.18 },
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

// scheme-mode: cyclic — fg dots over bg slot 0
export const lissajousGrid: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Lissajous Grid',
  description: 'A grid of dots that each trace looping figure-eight and pretzel-like orbits, all moving together in a seamless cycle',
  paramDefs,
  defaultModulations,
  animatable: { defaultDurationMs: 6000, defaultFps: 30, loopable: true },
  perfScore: {
    reference: { isolated_p75_ms: 0.3, composite_4_p75_ms: 0.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./lissajous-grid.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      return {
        u_cellSize: getParam(options, paramDefs, 'cellSize'),
        u_freqA: getParam(options, paramDefs, 'freqA'),
        u_freqB: getParam(options, paramDefs, 'freqB'),
        u_dotSize: getParam(options, paramDefs, 'dotSize'),
        u_phase: getParam(options, paramDefs, 'phase'),
        u_granularity: granularity,
        // Grid-phase centering in the .frag uses only the folded cell; no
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
    const bgRgb = hexToRgb(bg) as [number, number, number];
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const phase = getParam(options, paramDefs, 'phase');
    const a = Math.round(getParam(options, paramDefs, 'freqA'));
    const b = Math.round(getParam(options, paramDefs, 'freqB'));
    const seedPhase = rand() * TWO_PI; // per-seed offset (GPU mirror: u_seed * 2π)
    const seedN = seedPhase / TWO_PI; // u_seed equivalent in [0,1)

    // Granularity zoom anchored about the canvas CENTER via centeredGridOrigin
    // — see pattern-spec §"Granularity Root Point". At granularity=1 the offset
    // vanishes (identity-at-1).
    const cell = cellSize * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const pad = 1 - dotSize - 0.1;

    // Cheap deterministic 2D hash so per-cell offsets/colours are stable.
    const fract = (n: number): number => n - Math.floor(n);
    const hash2 = (ix: number, iy: number, salt: number): [number, number] => {
      const hx = fract(Math.sin(ix * 127.1 + iy * 311.7 + salt) * 43758.5453);
      const hy = fract(Math.sin(ix * 269.5 + iy * 183.3 + salt + 7.0) * 43758.5453);
      return [hx, hy];
    };
    const hash1 = (ix: number, iy: number, salt: number): number =>
      fract(Math.sin(ix * 12.9898 + iy * 78.233 + salt) * 43758.5453);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    // Adaptive step: bigger canvases use bigger blocks to stay cheap on the CPU.
    const step = Math.max(1, Math.round(Math.min(width, height) / 600));

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        // ox/oy shift the grid so the nearest cell boundary to the canvas center
        // lands on it (center-root fix).
        const cellX = Math.floor((x + ox) / cell);
        const cellY = Math.floor((y + oy) / cell);
        const localX = (fract((x + ox) / cell) - 0.5) * 2;
        const localY = (fract((y + oy) / cell) - 0.5) * 2;

        const [hx, hy] = hash2(cellX, cellY, seedN * 101.7);
        const px = hx * TWO_PI;
        const py = hy * TWO_PI;

        const dotX = Math.cos(a * phase + px) * pad;
        const dotY = Math.sin(b * phase + py) * pad;

        const ddx = localX - dotX;
        const ddy = localY - dotY;
        const dist = Math.sqrt(ddx * ddx + ddy * ddy);
        // smoothstep(dotSize, dotSize*0.5, dist) — note edges reversed (1 inside).
        let dot = (dotSize - dist) / (dotSize - dotSize * 0.5);
        dot = Math.max(0, Math.min(1, dot));
        dot = dot * dot * (3 - 2 * dot);

        const ci = Math.floor(hash1(cellX, cellY, seedN * 33.0) * 7) % 7;
        const dotCol = fg[ci];

        const r = Math.round(bgRgb[0] + (dotCol[0] - bgRgb[0]) * dot);
        const g = Math.round(bgRgb[1] + (dotCol[1] - bgRgb[1]) * dot);
        const bl = Math.round(bgRgb[2] + (dotCol[2] - bgRgb[2]) * dot);

        for (let sy = 0; sy < step && y + sy < height; sy++) {
          for (let sx = 0; sx < step && x + sx < width; sx++) {
            const idx = ((y + sy) * width + (x + sx)) * 4;
            data[idx] = r;
            data[idx + 1] = g;
            data[idx + 2] = bl;
            data[idx + 3] = 255;
          }
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
