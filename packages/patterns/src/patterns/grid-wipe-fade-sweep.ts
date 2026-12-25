/**
 * grid-wipe-fade-sweep.ts — animated GLSL pattern: a colour wipe over a grid
 *
 * Grids & Lattices family, animated. A square lattice of filled cells (checker
 * parity) with a soft horizontal sweep front that wipes each cell from one
 * palette colour to another as it passes. Motion comes from a host-resolved
 * `sweepPhase` (0..1 = front position across the canvas); NO time math in the
 * shader.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, hexToRgb, paletteAt } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'grid-wipe-fade-sweep';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Number of grid cells across the short edge at granularity 1.
  {
    type: 'slider',
    key: 'gridCells',
    label: 'Grid Cells',
    min: 4,
    max: 32,
    step: 1,
    defaultValue: 10,
  },
  // Gutter thickness between cells as a fraction of cell size.
  {
    type: 'slider',
    key: 'gutterWidth',
    label: 'Gutter Width',
    min: 0,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.04,
  },
  // Soft-ramp width of the sweep front (fraction of canvas width).
  {
    type: 'slider',
    key: 'fadeWidth',
    label: 'Fade Width',
    min: 0.05,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.25,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Sweep front position 0..1 across the canvas. Host pre-resolves modulation;
  // NO time math in the shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'sweepPhase',
    label: 'Sweep Phase',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1, depth=1 ramps sweepPhase linearly 0→1 once per 4s
 * loop, sweeping the front left→right. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  sweepPhase: {
    paramKey: 'sweepPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — cells fade between two palette colours under a sweep
export const gridWipeFadeSweep: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Grid Wipe Fade Sweep',
  description: 'A soft color wipe sweeps across the lattice, fading each cell from one palette colour to another',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': grid cell parity + one fade ramp per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./grid-wipe-fade-sweep.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const gridCells = getParam(options, paramDefs, 'gridCells');
      const gutterWidth = getParam(options, paramDefs, 'gutterWidth');
      const fadeWidth = getParam(options, paramDefs, 'fadeWidth');
      const sweepPhase = getParam(options, paramDefs, 'sweepPhase');

      return {
        u_gridCells: gridCells * granularity, // granularity folds into cell count
        u_gutterWidth: gutterWidth,
        u_fadeWidth: fadeWidth,
        u_sweepPhase: sweepPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridCells = getParam(options, paramDefs, 'gridCells') * granularity;
    const gutterWidth = getParam(options, paramDefs, 'gutterWidth');
    const fadeWidth = getParam(options, paramDefs, 'fadeWidth');
    const sweepPhase = getParam(options, paramDefs, 'sweepPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];
    const [aR, aG, aB] = colors[2]; // pre-sweep colour A
    const [bR, bG, bB] = colors[5]; // post-sweep colour B

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const gy = (y / shortEdge) * gridCells;
      const cellY = Math.floor(gy);
      const gyf = gy - Math.floor(gy);
      for (let x = 0; x < width; x++) {
        const nx = x / width;
        const gxc = (x / shortEdge) * gridCells;
        const cellX = Math.floor(gxc);
        const gxf = gxc - Math.floor(gxc);

        // Gutter test: thin gaps between cells render as bg.
        const onGutter =
          Math.min(gxf, 1 - gxf) < gutterWidth || Math.min(gyf, 1 - gyf) < gutterWidth
            ? 1
            : 0;

        // Soft sweep ramp: cells left of the front fade to the post-sweep colour.
        let f = (sweepPhase - nx) / fadeWidth + 0.5;
        f = f < 0 ? 0 : f > 1 ? 1 : f;

        // Checker parity picks which colour is pre- vs post-sweep per cell.
        const parity = ((cellX + cellY) % 2 + 2) % 2;
        const rightR = parity < 0.5 ? aR : bR;
        const rightG = parity < 0.5 ? aG : bG;
        const rightB = parity < 0.5 ? aB : bB;
        const leftR = parity < 0.5 ? bR : aR;
        const leftG = parity < 0.5 ? bG : aG;
        const leftB = parity < 0.5 ? bB : aB;

        let r = rightR + (leftR - rightR) * f;
        let g = rightG + (leftG - rightG) * f;
        let b = rightB + (leftB - rightB) * f;
        if (onGutter) {
          r = bgR;
          g = bgG;
          b = bgB;
        }

        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
