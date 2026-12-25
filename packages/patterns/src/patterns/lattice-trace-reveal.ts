/**
 * lattice-trace-reveal.ts — animated GLSL pattern: a grid draws itself on
 *
 * Grids & Lattices family, animated. A square lattice (thin lines) is
 * progressively drawn on as a reveal front sweeps down the canvas — grid lines
 * exist only ABOVE the front, like the lattice is being traced in. Motion comes
 * from a host-resolved `revealPhase` (0..1 = front position down the canvas);
 * NO time math in the shader.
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

const PATTERN_NAME = 'lattice-trace-reveal';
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
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Reveal front position 0..1 down the canvas. Host pre-resolves modulation; NO
  // time math in the shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'revealPhase',
    label: 'Reveal Phase',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1, depth=1 ramps revealPhase linearly 0→1 once per 4s
 * loop, drawing the grid on top→bottom. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  revealPhase: {
    paramKey: 'revealPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: semantic — bg field, fg grid lines revealed behind a sweeping front
export const latticeTraceReveal: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Lattice Trace Reveal',
  description: 'A square lattice draws itself on as a reveal front sweeps down the canvas',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': grid distance + one reveal threshold per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./lattice-trace-reveal.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const gridCells = getParam(options, paramDefs, 'gridCells');
      const lineWidth = getParam(options, paramDefs, 'lineWidth');
      const revealPhase = getParam(options, paramDefs, 'revealPhase');

      return {
        u_gridCells: gridCells * granularity, // granularity folds into cell count
        u_lineWidth: lineWidth,
        u_revealPhase: revealPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridCells = getParam(options, paramDefs, 'gridCells') * granularity;
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const revealPhase = getParam(options, paramDefs, 'revealPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];
    const [lnR, lnG, lnB] = colors[2]; // grid line colour

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const half = lineWidth * 0.5;

    for (let y = 0; y < height; y++) {
      const ny = y / height;
      // Reveal front: grid is drawn only above the front position.
      const revealed = ny <= revealPhase ? 1 : 0;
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

        // Line is visible only where revealed; bg pixels stay exactly bg.
        const visible = onLine * revealed;
        const r = bgR + (lnR - bgR) * visible;
        const g = bgG + (lnG - bgG) * visible;
        const b = bgB + (lnB - bgB) * visible;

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
