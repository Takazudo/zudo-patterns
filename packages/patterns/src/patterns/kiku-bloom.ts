/**
 * kiku-bloom.ts — Japanese chrysanthemum (kiku 菊) radial-petal medallions with
 * a breathing bloom-pulse (animated GLSL pattern).
 *
 * Cultural Patterns — japanese-manga Batch A: Blossoms & Flowers (pgen#3028).
 *
 * Kiku (菊) is the chrysanthemum, an imperial emblem rendered as a dense burst
 * of fine radial petals. Each cell holds one chrysanthemum: radial petal sectors
 * cross concentric rings. A host-resolved `bloom` phase breathes the rings
 * outward and back (petals expand/contract). The shader contains NO time math —
 * `bloom` is host-resolved per frame; default 0 = static.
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

const PATTERN_NAME = 'kiku-bloom';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'bloom',
    label: 'Bloom',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Bloom Size',
    min: 40,
    max: 280,
    step: 1,
    defaultValue: 120,
  },
  {
    type: 'slider',
    key: 'petals',
    label: 'Petal Count',
    min: 8,
    max: 32,
    step: 1,
    defaultValue: 20,
  },
  {
    type: 'slider',
    key: 'rings',
    label: 'Ring Density',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps `bloom` through one full 2π cosine cycle per 4s
 * loop, so the chrysanthemum petals breathe outward and contract back exactly
 * once per loop. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  bloom: {
    paramKey: 'bloom',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI],
  },
};

// scheme-mode: indexed — petal/ring bands cycle through palette[0..7]
export const kikuBloom: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Kiku Bloom',
  description: 'Chrysanthemum medallions of fine radial petals breathing in a bloom-pulse',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': a handful of trig/floor ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.9, composite_4_p75_ms: 1.6 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./kiku-bloom.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const bloom = getParam(options, paramDefs, 'bloom');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const petals = getParam(options, paramDefs, 'petals');
      const rings = getParam(options, paramDefs, 'rings');
      return {
        u_bloom: bloom,
        u_cell: cellSize / granularity,
        u_petals: petals,
        u_rings: rings,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const cell = cellSize / granularity;
    const bloom = getParam(options, paramDefs, 'bloom');
    const petals = getParam(options, paramDefs, 'petals');
    const rings = getParam(options, paramDefs, 'rings');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const cs = Math.max(cell, 1);
    const TWO_PI = Math.PI * 2;
    const pulse = 1 + 0.35 * Math.cos(bloom);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const cx = x / cs - Math.floor(x / cs) - 0.5;
        const cy = y / cs - Math.floor(y / cs) - 0.5;

        const r = Math.sqrt(cx * cx + cy * cy);
        const angle = Math.atan2(cy, cx);

        const petalBand = (angle / TWO_PI + 0.5) * petals;
        const ringBand = r * rings * 2 * pulse;
        const bandRaw = Math.floor(petalBand) + Math.floor(ringBand);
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
