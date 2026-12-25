/**
 * lattice-dash-marquee.ts — animated GLSL pattern: marching dashes on a grid
 *
 * Grids & Lattices family, animated. A square lattice whose lines are dashed
 * (marching-ants), with the dashes crawling along the lines. Motion comes from
 * a host-resolved `marchPhase` (advance of the dash pattern); NO time math in
 * the shader.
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

const PATTERN_NAME = 'lattice-dash-marquee';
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
    defaultValue: 12,
  },
  // Grid line thickness as a fraction of cell size.
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.02,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.1,
  },
  // Dash count per cell along the line direction.
  {
    type: 'slider',
    key: 'dashFreq',
    label: 'Dash Freq',
    min: 1,
    max: 12,
    step: 1,
    defaultValue: 4,
  },
  // Dash duty — fraction of the dash period that is inked.
  {
    type: 'slider',
    key: 'dashRatio',
    label: 'Dash Ratio',
    min: 0.1,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.5,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Dash advance along the lines. Host pre-resolves modulation; NO time math in
  // the shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'marchPhase',
    label: 'March Phase',
    min: -2,
    max: 2,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1, depth=1 advances marchPhase by exactly one dash
 * period over the 4s loop. Since fract() is 1-periodic, the dashes return to
 * their start → seamless loop. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  marchPhase: {
    paramKey: 'marchPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: semantic — bg field, fg dashed grid lines that march
export const latticeDashMarquee: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Lattice Dash Marquee',
  description: 'Marching-ants dashes crawl along the lines of a square lattice',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': grid distance + dash fract test per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./lattice-dash-marquee.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const gridCells = getParam(options, paramDefs, 'gridCells');
      const lineWidth = getParam(options, paramDefs, 'lineWidth');
      const dashFreq = getParam(options, paramDefs, 'dashFreq');
      const dashRatio = getParam(options, paramDefs, 'dashRatio');
      const marchPhase = getParam(options, paramDefs, 'marchPhase');

      return {
        u_gridCells: gridCells * granularity, // granularity folds into cell count
        u_lineWidth: lineWidth,
        u_dashFreq: dashFreq,
        u_dashRatio: dashRatio,
        u_marchPhase: marchPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridCells = getParam(options, paramDefs, 'gridCells') * granularity;
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const dashFreq = getParam(options, paramDefs, 'dashFreq');
    const dashRatio = getParam(options, paramDefs, 'dashRatio');
    const marchPhase = getParam(options, paramDefs, 'marchPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];
    const [lnR, lnG, lnB] = colors[3]; // dashed line colour

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const half = lineWidth * 0.5;

    const fract = (v: number): number => v - Math.floor(v);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Grid coordinate in cells (short edge → gridCells cells).
        const gx = (x / shortEdge) * gridCells;
        const gy = (y / shortEdge) * gridCells;
        const fx = fract(gx);
        const fy = fract(gy);
        // Distance to nearest grid line in either axis.
        const dx = Math.min(fx, 1 - fx);
        const dy = Math.min(fy, 1 - fy);

        // Vertical line: along-coord is gy. Horizontal line: along-coord is gx.
        const inkV = fract(gy * dashFreq + marchPhase) < dashRatio ? 1 : 0;
        const onV = (dx < half ? 1 : 0) * inkV;
        const inkH = fract(gx * dashFreq + marchPhase) < dashRatio ? 1 : 0;
        const onH = (dy < half ? 1 : 0) * inkH;
        const ink = Math.max(onV, onH);

        const r = bgR + (lnR - bgR) * ink;
        const g = bgG + (lnG - bgG) * ink;
        const b = bgB + (lnB - bgB) * ink;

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
