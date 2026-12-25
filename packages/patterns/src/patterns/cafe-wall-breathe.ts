/**
 * cafe-wall-breathe.ts — café-wall illusion whose row offsets breathe in and out (animated GLSL pattern)
 *
 * Batch 281 — optical-illusions +5 (animated).
 *
 * The classic café-wall illusion: rows of light/dark tiles separated by mortar,
 * with alternating rows shifted horizontally so the mortar lines appear wedged.
 * A host-resolved phase param (`breathePhase`) scales the per-row shift so the
 * wedging "breathes" in and out. The shader contains NO time math —
 * `breathePhase` is host-resolved per frame (default 0 ⇒ static output matching
 * the CPU u_modActive==0.0 branch).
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

const PATTERN_NAME = 'cafe-wall-breathe';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Breathing amount of the per-row horizontal shift (fraction of a tile).
  // Default MUST be 0 (neutral = static, Convention 2).
  {
    type: 'slider',
    key: 'breathePhase',
    label: 'Breathe Phase',
    min: -1,
    max: 1,
    step: 0.005,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Tile size in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'tileSize',
    label: 'Tile Size',
    min: 12,
    max: 96,
    step: 1,
    defaultValue: 36,
  },
  // Mortar thickness as a fraction of the tile.
  {
    type: 'slider',
    key: 'mortar',
    label: 'Mortar',
    min: 0.02,
    max: 0.2,
    step: 0.005,
    defaultValue: 0.08,
  },
  granularityParam(),
];

/**
 * Sine LFO swings breathePhase symmetrically about 0 across the 4s loop so the
 * wedging breathes in then out and returns exactly to neutral (`loopable: true`).
 */
const defaultModulations: Record<string, ParamModulation> = {
  breathePhase: {
    paramKey: 'breathePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [0.5],
  },
};

// scheme-mode: indexed — mortar = palette[0], tiles = palette[1] / palette[4]
export const cafeWallBreathe: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Café Wall Breathe',
  description: 'Café-wall illusion whose wedged rows breathe in and out',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a few floor/fract + branch per pixel, no loops/fbm.
  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 0.9, composite_4_p75_ms: 1.6 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./cafe-wall-breathe.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const breathePhase = getParam(options, paramDefs, 'breathePhase');
      const tileSize = getParam(options, paramDefs, 'tileSize');
      const mortar = getParam(options, paramDefs, 'mortar');

      // Same fold order as generate(): tile shrinks as granularity grows.
      const tile = Math.fround(tileSize / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_tile: tile,
        u_mortar: mortar,
        u_breathePhase: breathePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const breathePhase = getParam(options, paramDefs, 'breathePhase');
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const mortar = getParam(options, paramDefs, 'mortar');

    const tile = Math.fround(tileSize / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const rowF = Math.floor(y / tile);
      const dir = rowF % 2 === 0 ? 1 : -1;
      const rowShift = dir * breathePhase * tile;
      const cellV = (y / tile) - Math.floor(y / tile);

      for (let x = 0; x < width; x++) {
        const xs = x + rowShift;
        const colF = Math.floor(xs / tile);
        const cellU = (xs / tile) - Math.floor(xs / tile);

        const isMortar =
          cellU < mortar ||
          cellU > 1 - mortar ||
          cellV < mortar ||
          cellV > 1 - mortar;

        const parity = (((colF + rowF) % 2) + 2) % 2;
        // Matches the GPU static branch: mortar→0, parity0→1, parity1→4.
        const bucket = isMortar ? 0 : parity < 1 ? 1 : 4;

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
