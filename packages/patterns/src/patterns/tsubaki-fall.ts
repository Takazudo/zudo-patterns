/**
 * tsubaki-fall.ts — Japanese camellia (tsubaki 椿) round blossoms drifting down
 * with a slow spin (animated GLSL pattern).
 *
 * Cultural Patterns — japanese-manga Batch A: Blossoms & Flowers (pgen#3028).
 *
 * Tsubaki (椿) is the camellia — round, full blossoms that famously drop WHOLE
 * rather than shedding petals. Each cell holds one round blossom; a host-resolved
 * `fall` phase drifts the whole field downward and slowly spins each blossom's
 * petals, so the blooms tumble while keeping their shape. The shader contains NO
 * time math — `fall` is host-resolved per frame; default 0 = static.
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

const PATTERN_NAME = 'tsubaki-fall';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'fall',
    label: 'Fall',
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
    min: 36,
    max: 240,
    step: 1,
    defaultValue: 100,
  },
  {
    type: 'slider',
    key: 'petals',
    label: 'Petal Count',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps `fall` through one full 2π cycle per 4s loop, so the
 * camellia field drifts down (and the blossoms spin) and returns seamlessly each
 * loop. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  fall: {
    paramKey: 'fall',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI],
  },
};

// scheme-mode: indexed — concentric petal bands cycle through palette[0..7]
export const tsubakiFall: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tsubaki Fall',
  description: 'Round camellia blossoms drifting downward while slowly spinning',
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
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./tsubaki-fall.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const fall = getParam(options, paramDefs, 'fall');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const petals = getParam(options, paramDefs, 'petals');
      return {
        u_fall: fall,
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
    const fall = getParam(options, paramDefs, 'fall');
    const petals = getParam(options, paramDefs, 'petals');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const cs = Math.max(cell, 1);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const fy = y + fall * cs;
      for (let x = 0; x < width; x++) {
        const cx = x / cs - Math.floor(x / cs) - 0.5;
        const cy = fy / cs - Math.floor(fy / cs) - 0.5;

        const r = Math.sqrt(cx * cx + cy * cy);
        const angle = Math.atan2(cy, cx) + fall;
        const petalR = r * (1 + 0.22 * Math.cos(angle * petals));
        const bandRaw = Math.floor(petalR * 12);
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
