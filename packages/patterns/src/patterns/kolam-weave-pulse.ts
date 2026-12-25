/**
 * kolam-weave-pulse.ts — interlaced Kolam loop grid with a pulsing color weave
 * (animated GLSL pattern).
 *
 * Cultural Patterns +20 Wave 5, family indian-sea, batch basic-184 (pgen#2997).
 *
 * Kolam is the South-Indian threshold art of unbroken loops drawn around a dot
 * grid. Here a square loop lattice (sinusoidal warp/weft threads) is colored by
 * cell index; a modulatable `weavePhase` shifts the cell→palette mapping so the
 * woven color bands pulse diagonally across the grid. The shader contains NO
 * time math — `weavePhase` is host-resolved per frame.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'kolam-weave-pulse';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

// Base cell count across the short edge. Folded by granularity (busier = more
// loops). Thread width / weave skew / color rate are structural sliders below.
const BASE_CELLS = 7;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ───────────────────────────────────────────────────────
  // Diagonal weave phase added to the cell→palette mapping. Host pre-resolves it
  // (resolveModulatedParams runs before buildUniforms/generate). NO time math in
  // the shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'weavePhase',
    label: 'Weave Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ─────────────
  // Loop thread thickness as a fraction of the cell half-size.
  {
    type: 'slider',
    key: 'threadWidth',
    label: 'Thread Width',
    min: 0.05,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.18,
  },
  // Sinusoidal warp amplitude of the woven threads (in cell units).
  {
    type: 'slider',
    key: 'weaveSkew',
    label: 'Weave Skew',
    min: 0,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.22,
  },
  // Palette bands per cell — how fast color cycles diagonally.
  {
    type: 'slider',
    key: 'colorRate',
    label: 'Color Rate',
    min: 0.2,
    max: 3,
    step: 0.05,
    defaultValue: 1,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps weavePhase by one full cell period per 4s loop,
 * so the woven color bands pulse diagonally and wrap seamlessly. Integer rate
 * guarantees the LFO returns to its start value at loop end.
 */
const defaultModulations: Record<string, ParamModulation> = {
  weavePhase: {
    paramKey: 'weavePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — woven loop cells cycle through palette[0..7]
export const kolamWeavePulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Kolam Weave Pulse',
  description: 'Interlaced Kolam loop grid pulsing color diagonally — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./kolam-weave-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const weavePhase = getParam(options, paramDefs, 'weavePhase');
      const threadWidth = getParam(options, paramDefs, 'threadWidth');
      const weaveSkew = getParam(options, paramDefs, 'weaveSkew');
      const colorRate = getParam(options, paramDefs, 'colorRate');

      return {
        u_cells: BASE_CELLS * granularity,
        u_weavePhase: weavePhase,
        u_threadWidth: threadWidth,
        u_weaveSkew: weaveSkew,
        u_colorRate: colorRate,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cells = BASE_CELLS * granularity;
    const weavePhase = getParam(options, paramDefs, 'weavePhase');
    const threadWidth = getParam(options, paramDefs, 'threadWidth');
    const weaveSkew = getParam(options, paramDefs, 'weaveSkew');
    const colorRate = getParam(options, paramDefs, 'colorRate');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [br, bg, bb] = colors[0];

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = (y / shortEdge) * cells;
      for (let x = 0; x < width; x++) {
        const ux = (x / shortEdge) * cells;

        // Sinusoidal warp/weft — threads sway as they cross the cell.
        const cxIdx = Math.floor(ux);
        const cyIdx = Math.floor(uy);
        const fx = ux - cxIdx;
        const fy = uy - cyIdx;

        // Distance to the woven thread centers (vertical + horizontal).
        const warpX = fx - 0.5 + weaveSkew * Math.sin(uy * TWO_PI);
        const warpY = fy - 0.5 + weaveSkew * Math.sin(ux * TWO_PI);
        const dThread = Math.min(Math.abs(warpX), Math.abs(warpY));

        const idx = (y * width + x) * 4;
        if (dThread <= threadWidth) {
          const bandRaw = Math.floor((cxIdx + cyIdx) * colorRate + weavePhase);
          const bucket = ((bandRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
          const [cr, cg, cb] = colors[bucket];
          data[idx] = cr;
          data[idx + 1] = cg;
          data[idx + 2] = cb;
        } else {
          data[idx] = br;
          data[idx + 1] = bg;
          data[idx + 2] = bb;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
