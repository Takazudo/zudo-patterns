/**
 * ume-twinkle.ts — Japanese plum blossom (ume 梅) five-petal flowers with a
 * gentle scale twinkle (animated GLSL pattern).
 *
 * Cultural Patterns — japanese-manga Batch A: Blossoms & Flowers (pgen#3028).
 *
 * Ume (梅) is the plum blossom — a simple five-petal flower that signals early
 * spring. Each cell holds one blossom: a five-lobed rose outline banded into
 * palette colours. A host-resolved `twinkle` phase gently scales the blossom
 * radius up and down for a subtle shimmer. The shader contains NO time math —
 * `twinkle` is host-resolved per frame; default 0 = static.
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

const PATTERN_NAME = 'ume-twinkle';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'twinkle',
    label: 'Twinkle',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Blossom Size',
    min: 32,
    max: 220,
    step: 1,
    defaultValue: 90,
  },
  {
    type: 'slider',
    key: 'petals',
    label: 'Petal Count',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps `twinkle` through one full 2π sine cycle per 4s
 * loop, so each blossom twinkles (scales up then back) exactly once per loop.
 * Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  twinkle: {
    paramKey: 'twinkle',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI],
  },
};

// scheme-mode: indexed — petal bands cycle through palette[0..7]
export const umeTwinkle: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Ume Twinkle',
  description: 'Five-petal plum blossoms twinkling with a gentle scale shimmer',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': a few trig/floor ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./ume-twinkle.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const twinkle = getParam(options, paramDefs, 'twinkle');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const petals = getParam(options, paramDefs, 'petals');
      return {
        u_twinkle: twinkle,
        u_cell: cellSize / granularity,
        u_petals: petals,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const cell = cellSize / granularity;
    const twinkle = getParam(options, paramDefs, 'twinkle');
    const petals = getParam(options, paramDefs, 'petals');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const cs = Math.max(cell, 1);
    const twk = 1 + 0.18 * Math.sin(twinkle);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const cx = x / cs - Math.floor(x / cs) - 0.5;
        const cy = y / cs - Math.floor(y / cs) - 0.5;

        const r = Math.sqrt(cx * cx + cy * cy);
        const angle = Math.atan2(cy, cx);

        const petalR = (r / twk) * (1 + 0.45 * Math.cos(angle * petals));
        const bandRaw = Math.floor(petalR * 14);
        const bucket = ((bandRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
