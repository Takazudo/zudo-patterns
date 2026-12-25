/**
 * tomoe-swirl.ts — Mitsudomoe (三つ巴) three-comma swirl, rotating (animated GLSL pattern).
 *
 * Batch D: Geometric Wagara (pgen#3031).
 *
 * Mitsudomoe is the classic Japanese family-crest motif of three comma shapes
 * (tomoe) chasing each other inside a circle, tiled across the canvas. A
 * host-resolved `swirl` phase rotates each tomoe disc; default 0 = static. The
 * shader contains NO time math — `swirl` is host-resolved per frame.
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

const PATTERN_NAME = 'tomoe-swirl';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'swirl',
    label: 'Swirl',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Crest Size',
    min: 40,
    max: 220,
    step: 1,
    defaultValue: 96,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 rotates the tomoe disc through one full turn per 4s loop.
 * Integer rate → seamless loop; depth 2π covers one complete revolution.
 */
const defaultModulations: Record<string, ParamModulation> = {
  swirl: {
    paramKey: 'swirl',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — the three comma arms map to palette colors
export const tomoeSwirl: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tomoe Swirl',
  description: 'Three-comma mitsudomoe crests rotating in a tiled grid',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel atan/floor arithmetic, no loops, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./tomoe-swirl.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const swirl = getParam(options, paramDefs, 'swirl');
      return {
        u_swirl: swirl,
        u_cell: cellSize / granularity,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const cell = Math.max(cellSize / granularity, 1);
    const swirl = getParam(options, paramDefs, 'swirl');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const rot = swirl * TWO_PI;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Local coordinate inside the current tile, centered.
        const lx = (((x % cell) + cell) % cell) / cell - 0.5;
        const ly = (((y % cell) + cell) % cell) / cell - 0.5;
        const r = Math.sqrt(lx * lx + ly * ly);
        // Angle, rotated by the swirl phase.
        const ang = Math.atan2(ly, lx) + rot;
        // Three commas: spiral arm boundary in (angle, radius).
        // arm = 3-fold sector with a radial twist (the comma's hook).
        const spiral = ang * 3 + r * TWO_PI * 2;
        const sectorRaw = Math.floor(spiral / TWO_PI);
        // Outside the disc → background bucket 0; inside → cycle palette arms.
        let bucket: number;
        if (r > 0.5) {
          bucket = 0;
        } else {
          bucket = (((sectorRaw % (PALETTE_SIZE - 1)) + (PALETTE_SIZE - 1)) % (PALETTE_SIZE - 1)) + 1;
        }

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr;
        data[idx + 1] = cg;
        data[idx + 2] = cb;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
