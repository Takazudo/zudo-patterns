/**
 * grid-glint-shimmer-wave.ts — animated GLSL pattern: a diagonal glint over a grid
 *
 * Grids & Lattices family, animated. A faint square grid (thin lines) with a
 * bright DIAGONAL glint band that shimmers across the canvas at 45°, brightening
 * the grid lines beneath it. Motion comes from a host-resolved `glintPhase`
 * (0..1 = glint position along the diagonal); NO time math in the shader.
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

const PATTERN_NAME = 'grid-glint-shimmer-wave';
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
    defaultValue: 14,
  },
  // Grid line thickness as a fraction of cell size.
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.02,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.08,
  },
  // Diagonal extent of the glint band (fraction of the diagonal projection).
  {
    type: 'slider',
    key: 'glintWidth',
    label: 'Glint Width',
    min: 0.03,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.14,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Glint position 0..1 along the diagonal. Host pre-resolves modulation; NO time
  // math in the shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'glintPhase',
    label: 'Glint Phase',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1, depth=1 ramps glintPhase linearly 0→1 once per 4s
 * loop, sweeping the glint along the diagonal. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  glintPhase: {
    paramKey: 'glintPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: semantic — bg field, fg grid lines, fg glint highlight
export const gridGlintShimmerWave: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Grid Glint Shimmer Wave',
  description: 'A diagonal glint band shimmers across a square grid, brightening the lines beneath it',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': grid distance + one glint falloff per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./grid-glint-shimmer-wave.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const gridCells = getParam(options, paramDefs, 'gridCells');
      const lineWidth = getParam(options, paramDefs, 'lineWidth');
      const glintWidth = getParam(options, paramDefs, 'glintWidth');
      const glintPhase = getParam(options, paramDefs, 'glintPhase');

      return {
        u_gridCells: gridCells * granularity, // granularity folds into cell count
        u_lineWidth: lineWidth,
        u_glintWidth: glintWidth,
        u_glintPhase: glintPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridCells = getParam(options, paramDefs, 'gridCells') * granularity;
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const glintWidth = getParam(options, paramDefs, 'glintWidth');
    const glintPhase = getParam(options, paramDefs, 'glintPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];
    const [lnR, lnG, lnB] = colors[2]; // grid line colour
    const [glR, glG, glB] = colors[5]; // glint highlight colour

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const half = lineWidth * 0.5;

    for (let y = 0; y < height; y++) {
      const ny = y / height;
      for (let x = 0; x < width; x++) {
        const nx = x / width;
        // Diagonal projection (45° in normalized canvas space), range 0..1.
        const proj = (nx + ny) * 0.5;
        const dg = (proj - glintPhase) / glintWidth;
        const glint = Math.exp(-dg * dg);

        // Grid coordinate in cells (short edge → gridCells cells).
        const gx = (x / shortEdge) * gridCells;
        const gy = (y / shortEdge) * gridCells;
        const fx = gx - Math.floor(gx);
        const fy = gy - Math.floor(gy);
        // Distance to nearest grid line in either axis.
        const dx = Math.min(fx, 1 - fx);
        const dy = Math.min(fy, 1 - fy);
        const onLine = dx < half || dy < half ? 1 : 0;

        // Line colour is the base; glint lifts toward the highlight on grid lines.
        const lift = onLine * glint;
        let r = bgR + (lnR - bgR) * onLine;
        let g = bgG + (lnG - bgG) * onLine;
        let b = bgB + (lnB - bgB) * onLine;
        r = r + (glR - r) * lift;
        g = g + (glG - g) * lift;
        b = b + (glB - b) * lift;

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
