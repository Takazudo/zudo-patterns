/**
 * lattice-scanbeam-sweep.ts — animated GLSL pattern: a scan-beam over a grid
 *
 * Grids & Lattices family, animated. A faint square grid (thin lines) with a
 * bright horizontal scan-beam that travels top→bottom, lighting up the grid
 * lines it crosses. Motion comes from a host-resolved `scanPhase` (0..1 = beam
 * position down the canvas); NO time math in the shader.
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

const PATTERN_NAME = 'lattice-scanbeam-sweep';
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
    defaultValue: 0.08,
  },
  // Vertical extent of the scan-beam glow (fraction of canvas height).
  {
    type: 'slider',
    key: 'beamWidth',
    label: 'Beam Width',
    min: 0.05,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.22,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Beam position 0..1 down the canvas. Host pre-resolves modulation; NO time
  // math in the shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'scanPhase',
    label: 'Scan Phase',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1, depth=1 ramps scanPhase linearly 0→1 once per 4s
 * loop, sweeping the beam top→bottom. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  scanPhase: {
    paramKey: 'scanPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: semantic — bg field, fg grid lines, fg scan-beam highlight
export const latticeScanbeamSweep: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Lattice Scanbeam Sweep',
  description: 'A bright scan-beam travels down a faint square grid, lighting the lines it crosses',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': grid distance + one beam falloff per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./lattice-scanbeam-sweep.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const gridCells = getParam(options, paramDefs, 'gridCells');
      const lineWidth = getParam(options, paramDefs, 'lineWidth');
      const beamWidth = getParam(options, paramDefs, 'beamWidth');
      const scanPhase = getParam(options, paramDefs, 'scanPhase');

      return {
        u_gridCells: gridCells * granularity, // granularity folds into cell count
        u_lineWidth: lineWidth,
        u_beamWidth: beamWidth,
        u_scanPhase: scanPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridCells = getParam(options, paramDefs, 'gridCells') * granularity;
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const beamWidth = getParam(options, paramDefs, 'beamWidth');
    const scanPhase = getParam(options, paramDefs, 'scanPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];
    const [lnR, lnG, lnB] = colors[2]; // grid line colour
    const [bmR, bmG, bmB] = colors[4]; // beam highlight colour

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const half = lineWidth * 0.5;

    for (let y = 0; y < height; y++) {
      const ny = y / height;
      // Beam falloff (Gaussian) about scanPhase down the canvas.
      const db = (ny - scanPhase) / beamWidth;
      const beam = Math.exp(-db * db);
      for (let x = 0; x < width; x++) {
        // Grid coordinate in cells (short edge → gridCells cells).
        const gx = (x / shortEdge) * gridCells;
        const gy = (y / shortEdge) * gridCells;
        const fx = gx - Math.floor(gx);
        const fy = gy - Math.floor(gy);
        // Distance to nearest grid line in either axis.
        const dx = Math.min(fx, 1 - fx);
        const dy = Math.min(fy, 1 - fy);
        const onLine = dx < half || dy < half ? 1 : 0;

        // Line colour is the base; beam lifts toward the highlight on grid lines.
        const lift = onLine * beam;
        let r = bgR + (lnR - bgR) * onLine;
        let g = bgG + (lnG - bgG) * onLine;
        let b = bgB + (lnB - bgB) * onLine;
        r = r + (bmR - r) * lift;
        g = g + (bmG - g) * lift;
        b = b + (bmB - b) * lift;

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
