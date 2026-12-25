/**
 * bauhaus-shape-shuffle — Bauhaus grid of primitive shapes whose palette
 * assignment shuffles cell-by-cell as a phase wave sweeps the grid (animated).
 *
 * Art Movements & Retro family, batch basic-190 (epic pgen#2960).
 *
 * A square grid of Bauhaus primitives (circle / quarter-disc / triangle wedge)
 * tinted from the palette. A travelling `shufflePhase` advances a per-cell
 * integer color offset so the colors appear to reshuffle across the grid like
 * a Bauhaus composition rearranging itself. The shader contains NO time math —
 * `shufflePhase` is host-resolved per frame.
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
import { granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'bauhaus-shape-shuffle';

const PALETTE_SIZE = 8;

// Base cell size in pixels at granularity=1. granularity divides this so higher
// granularity → smaller cells.
const BASE_CELL = 80;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Per-cell color-shuffle phase. Host resolves modulation before generate() /
  // buildUniforms. Default 0 (neutral = static, byte-matches GPU static branch).
  {
    type: 'slider',
    key: 'shufflePhase',
    label: 'Shuffle Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ────────────────
  // Shape fill radius as a fraction of the half-cell. Default 0.78.
  {
    type: 'slider',
    key: 'shapeScale',
    label: 'Shape Scale',
    min: 0.4,
    max: 1,
    step: 0.01,
    defaultValue: 0.78,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps shufflePhase across one full palette cycle per
 * 4s loop. Integer rate + integer depth (PALETTE_SIZE) → the per-cell offset
 * returns to its start at the loop seam (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  shufflePhase: {
    paramKey: 'shufflePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — cells cycle through palette[1..7]; bg = palette[0]
export const bauhausShapeShuffle: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Bauhaus Shape Shuffle',
  description: 'Bauhaus primitives in a grid whose palette reshuffles as a phase wave sweeps',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': grid math + a few arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.3 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./bauhaus-shape-shuffle.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const shufflePhase = getParam(options, paramDefs, 'shufflePhase');
      const shapeScale = getParam(options, paramDefs, 'shapeScale');

      const cell = BASE_CELL / granularity;
      const { ox, oy } = centeredGridOrigin(options.width, options.height, cell);

      return {
        u_cell: cell,
        u_shapeScale: shapeScale,
        u_shufflePhase: shufflePhase,
        u_gridOrigin: [ox, oy],
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = BASE_CELL / granularity;
    const shufflePhase = getParam(options, paramDefs, 'shufflePhase');
    const shapeScale = getParam(options, paramDefs, 'shapeScale');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const half = cell * 0.5;
    const fillRadius = half * shapeScale;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const lx = x - ox;
        const ly = y - oy;

        const ci = Math.floor(lx / cell);
        const ri = Math.floor(ly / cell);

        // Local coords within the cell, centered.
        const fx = lx - (ci * cell + half);
        const fy = ly - (ri * cell + half);

        // Per-cell shape index (0,1,2) and color offset, both seed-independent.
        const shape = ((((ci + ri) % 3) + 3) % 3);
        const offset = Math.floor(shufflePhase) + ci * 2 + ri * 3;
        const colorIdx = ((((offset % 7) + 7) % 7)) + 1; // 1..7

        let inside = false;
        if (shape === 0) {
          // Circle.
          inside = fx * fx + fy * fy <= fillRadius * fillRadius;
        } else if (shape === 1) {
          // Diamond (rotated square).
          inside = Math.abs(fx) + Math.abs(fy) <= fillRadius;
        } else {
          // Triangle wedge pointing up.
          inside =
            fy <= fillRadius &&
            fy >= -fillRadius &&
            Math.abs(fx) <= (fillRadius - fy) * 0.5 + 0.0001;
        }

        let r: number;
        let g: number;
        let b: number;
        if (inside) {
          const [cr, cg, cb] = colors[colorIdx];
          r = cr;
          g = cg;
          b = cb;
        } else {
          r = bg[0];
          g = bg[1];
          b = bg[2];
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
