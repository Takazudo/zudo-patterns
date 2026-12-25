import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, hexToRgb, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'wave-grid';
const TWO_PI = Math.PI * 2;

/**
 * Animated GLSL pattern: dot-grid heightfield with a travelling ripple.
 *
 * Each grid cell holds one fg dot whose radius pulses with a ripple expanding
 * from the canvas centre: r = base*(0.5+0.5*sin(phase - dist(node,center)*k)).
 * The motion enters ONLY through sin(phase), so the sawtooth phase sweep loops
 * seamlessly. fg dots over the bg.
 */
const paramDefs: ParamDef[] = [
  // Grid cell size. Seed-randomized for per-seed variety on the CPU path
  // (the GPU reads its default — documented delta in wave-grid.frag).
  { type: 'slider', key: 'cellSize', label: 'Cell Size', min: 0.4, max: 2, step: 0.05, defaultValue: 0.9 },
  // Max dot radius as a fraction of the half-cell.
  { type: 'slider', key: 'dotMax', label: 'Dot Max', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  // Spatial frequency of the travelling ripple.
  { type: 'slider', key: 'rippleK', label: 'Ripple', min: 0.005, max: 0.06, step: 0.001, defaultValue: 0.02, advanced: true },
  // MOTION param — neutral 0; driven by the default sawtooth LFO below.
  { type: 'slider', key: 'phase', label: 'Phase', min: -6.2832, max: 6.2832, step: 0.001, defaultValue: 0 },
  // Granularity (zoom) knob. Seed-randomizes like any slider (pgen#3474); the
  // granularity:true flag now marks only the zoom-knob identity (render-path
  // oversample compensation), not a randomization exclusion.
  granularityParam(),
];

// One full sawtooth sweep of phase across [0, 2π) per loop = seamless ripple.
const defaultModulations: Record<string, ParamModulation> = {
  phase: {
    paramKey: 'phase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: cyclic — fg dots over bg
export const waveGrid: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Wave Grid',
  description: 'Animated dot grid whose dot sizes ripple outward from the centre',
  paramDefs,
  defaultModulations,
  animatable: { defaultDurationMs: 6000, defaultFps: 30, loopable: true },
  perfScore: {
    reference: { isolated_p75_ms: 0.3, composite_4_p75_ms: 0.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./wave-grid.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      return {
        u_cellSize: getParam(options, paramDefs, 'cellSize'),
        u_dotMax: getParam(options, paramDefs, 'dotMax'),
        u_rippleK: getParam(options, paramDefs, 'rippleK'),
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
    const bgRgb = hexToRgb(bg) as [number, number, number];
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const dotMax = getParam(options, paramDefs, 'dotMax');
    const rippleK = getParam(options, paramDefs, 'rippleK');
    const phase = getParam(options, paramDefs, 'phase');
    const seedPhase = rand() * TWO_PI; // per-seed offset (GPU mirror: u_seed * 2π)

    const minDim = Math.min(width, height);
    const cell = Math.max(4, cellSize * minDim * 0.06 * granularity);
    const cx = width / 2;
    const cy = height / 2;

    // Center the dot lattice so granularity scales symmetrically from the canvas
    // center (centeredGridOrigin returns zero offset at granularity=1 — identity-at-1).
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    // Adaptive step: bigger canvases use bigger blocks to stay cheap on the CPU.
    const step = Math.max(1, Math.round(Math.min(width, height) / 600));

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const cellIdX = Math.floor((x - ox) / cell);
        const cellIdY = Math.floor((y - oy) / cell);
        const ccx = cellIdX * cell + ox + cell / 2;
        const ccy = cellIdY * cell + oy + cell / 2;

        const dc = Math.hypot(ccx - cx, ccy - cy);
        const pulse = 0.5 + 0.5 * Math.sin(phase + seedPhase - dc * rippleK);
        const r = dotMax * cell * 0.5 * pulse;

        const dist = Math.hypot(x - ccx, y - ccy);
        const aa = Math.max(1, cell * 0.02);
        // smoothstep(r - aa, r + aa, dist) -> coverage = 1 - that
        let coverage: number;
        if (dist <= r - aa) coverage = 1;
        else if (dist >= r + aa) coverage = 0;
        else {
          const tt = (dist - (r - aa)) / (2 * aa);
          const s = tt * tt * (3 - 2 * tt);
          coverage = 1 - s;
        }

        const ci = ((cellIdX + cellIdY) % 7 + 7) % 7;
        const f = fg[ci];
        const rr = Math.round(bgRgb[0] + (f[0] - bgRgb[0]) * coverage);
        const gg = Math.round(bgRgb[1] + (f[1] - bgRgb[1]) * coverage);
        const bb = Math.round(bgRgb[2] + (f[2] - bgRgb[2]) * coverage);

        for (let sy = 0; sy < step && y + sy < height; sy++) {
          for (let sx = 0; sx < step && x + sx < width; sx++) {
            const idx = ((y + sy) * width + (x + sx)) * 4;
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
