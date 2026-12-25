/**
 * fuji-cascade.ts — Japanese wisteria (fuji 藤) hanging flower clusters with a
 * downward sway cascade (animated GLSL pattern).
 *
 * Cultural Patterns — japanese-manga Batch A: Blossoms & Flowers (pgen#3028).
 *
 * Fuji (藤) is wisteria — long racemes of flowers that hang down and sway in the
 * breeze. Vertical columns of flower beads hang from the top; a host-resolved
 * `cascade` phase swings the racemes sideways (sway grows with depth, like a
 * pendulum heavier at the tip) and slides the beads downward. The shader
 * contains NO time math — `cascade` is host-resolved per frame; default 0 =
 * static.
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

const PATTERN_NAME = 'fuji-cascade';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'cascade',
    label: 'Cascade',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Column Spacing',
    min: 24,
    max: 180,
    step: 1,
    defaultValue: 72,
  },
  {
    type: 'slider',
    key: 'sway',
    label: 'Sway Amount',
    min: 0,
    max: 1.2,
    step: 0.01,
    defaultValue: 0.5,
  },
  {
    type: 'slider',
    key: 'beads',
    label: 'Bead Frequency',
    min: 1,
    max: 6,
    step: 0.5,
    defaultValue: 2.5,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps `cascade` through one full 2π cycle per 4s loop, so
 * the wisteria racemes swing fully sideways and the beads cascade once per loop.
 * Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  cascade: {
    paramKey: 'cascade',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI],
  },
};

// scheme-mode: indexed — column/bead bands cycle through palette[0..7]
export const fujiCascade: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Fuji Cascade',
  description: 'Hanging wisteria racemes swaying sideways as flower beads cascade down',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': a couple of sin()/floor() ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./fuji-cascade.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const cascade = getParam(options, paramDefs, 'cascade');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const sway = getParam(options, paramDefs, 'sway');
      const beads = getParam(options, paramDefs, 'beads');
      return {
        u_cascade: cascade,
        u_cell: cellSize / granularity,
        u_sway: sway,
        u_beads: beads,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const cell = cellSize / granularity;
    const cascade = getParam(options, paramDefs, 'cascade');
    const sway = getParam(options, paramDefs, 'sway');
    const beads = getParam(options, paramDefs, 'beads');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const cs = Math.max(cell, 1);
    const swayPhase = Math.sin(cascade);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const row = y / cs;
      const swayAmt = sway * row * swayPhase;
      const beadPhase = row * beads - cascade;
      const bead = Math.floor(beadPhase);
      for (let x = 0; x < width; x++) {
        const col = x / cs;
        const colWarp = col + swayAmt;
        const column = Math.floor(colWarp);
        const bandRaw = column + bead;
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
