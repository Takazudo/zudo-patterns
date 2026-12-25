/**
 * mesh-grid-breath-pulse.ts — animated GLSL pattern: a breathing square grid
 *
 * Grids & Lattices family, animated. A square mesh grid whose line thickness
 * breathes in and out — the whole lattice inhales (thick lines) and exhales
 * (thin lines) together. Motion comes from a host-resolved `breathPhase`
 * (-1..1, added to the base line width); NO time math in the shader.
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

const PATTERN_NAME = 'mesh-grid-breath-pulse';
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
  // Base grid line thickness as a fraction of cell size.
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.04,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.16,
  },
  // How much breathPhase swings the line width.
  {
    type: 'slider',
    key: 'breathAmount',
    label: 'Breath Amount',
    min: 0.02,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.12,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Breath offset -1..1 added (scaled by breathAmount) to the line width. Host
  // pre-resolves modulation; NO time math. Default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'breathPhase',
    label: 'Breath Phase',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 swings breathPhase smoothly -1→1→-1 once per 4s loop, so
 * the grid inhales and exhales once. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  breathPhase: {
    paramKey: 'breathPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: semantic — bg field, fg grid lines that breathe thicker/thinner
export const meshGridBreathPulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Mesh Grid Breath Pulse',
  description: 'A square mesh grid whose line thickness breathes in and out together',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': grid distance + a smoothstep edge per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./mesh-grid-breath-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const gridCells = getParam(options, paramDefs, 'gridCells');
      const lineWidth = getParam(options, paramDefs, 'lineWidth');
      const breathAmount = getParam(options, paramDefs, 'breathAmount');
      const breathPhase = getParam(options, paramDefs, 'breathPhase');

      return {
        u_gridCells: gridCells * granularity, // granularity folds into cell count
        u_lineWidth: lineWidth,
        u_breathAmount: breathAmount,
        u_breathPhase: breathPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridCells = getParam(options, paramDefs, 'gridCells') * granularity;
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const breathAmount = getParam(options, paramDefs, 'breathAmount');
    const breathPhase = getParam(options, paramDefs, 'breathPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];
    const [lnR, lnG, lnB] = colors[3]; // grid line colour

    const shortEdge = Math.min(width, height);

    // Effective half-width with the breath offset, clamped > 0.
    const halfBase = Math.max(0.005, (lineWidth + breathPhase * breathAmount) * 0.5);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const gy = (y / shortEdge) * gridCells;
      const fy = gy - Math.floor(gy);
      const dy = Math.min(fy, 1 - fy);
      for (let x = 0; x < width; x++) {
        const gx = (x / shortEdge) * gridCells;
        const fx = gx - Math.floor(gx);
        const dx = Math.min(fx, 1 - fx);
        const d = Math.min(dx, dy);
        const onLine = d < halfBase ? 1 : 0;

        const r = bgR + (lnR - bgR) * onLine;
        const g = bgG + (lnG - bgG) * onLine;
        const b = bgB + (lnB - bgB) * onLine;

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
