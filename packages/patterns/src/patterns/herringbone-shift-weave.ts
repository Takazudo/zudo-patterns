/**
 * herringbone-shift-weave.ts — herringbone weave with a shifting diagonal (animated GLSL pattern)
 *
 * Batch 279 — zigzag-chevron +5 (animated).
 *
 * Herringbone tiling: each checker cell flips the diagonal weave direction; the
 * diagonal coordinate is offset by a host-resolved phase param (`weavePhase`),
 * so the weave slides through the herringbone. The shader contains NO time math
 * — `weavePhase` is host-resolved per frame (default 0 ⇒ static output matching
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

const PATTERN_NAME = 'herringbone-shift-weave';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Diagonal weave offset. Host runs resolveModulatedParams BEFORE
  // buildUniforms/generate(); this already holds the per-frame value.
  // Default MUST be 0 (neutral = static, Convention 2).
  {
    type: 'slider',
    key: 'weavePhase',
    label: 'Weave Phase',
    min: -16,
    max: 16,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Herringbone brick (cell) size in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'brickSize',
    label: 'Brick Size',
    min: 16,
    max: 160,
    step: 1,
    defaultValue: 56,
  },
  // Diagonal stripe period within each brick, in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'weaveWidth',
    label: 'Weave Width',
    min: 6,
    max: 60,
    step: 1,
    defaultValue: 16,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps weavePhase across exactly one palette cycle per 4s loop
 * (depth = PALETTE_SIZE stripes), so the weave slides one full color period and
 * wraps seamlessly (`loopable: true`).
 */
const defaultModulations: Record<string, ParamModulation> = {
  weavePhase: {
    paramKey: 'weavePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — weave stripes cycle through palette[0..7]
export const herringboneShiftWeave: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Herringbone Shift Weave',
  description: 'Herringbone tiling whose diagonal weave slides through the bricks',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a floor() for the cell + a floor() for the stripe, no loops/fbm.
  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.3 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./herringbone-shift-weave.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const brickSize = getParam(options, paramDefs, 'brickSize');
      const weaveWidth = getParam(options, paramDefs, 'weaveWidth');
      const weavePhase = getParam(options, paramDefs, 'weavePhase');

      // Same fold order as generate(): both scales shrink as granularity grows.
      const brickScale = Math.fround(brickSize / granularity);
      const weaveScale = Math.fround(weaveWidth / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_brickScale: brickScale,
        u_weaveScale: weaveScale,
        u_weavePhase: weavePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const brickSize = getParam(options, paramDefs, 'brickSize');
    const weaveWidth = getParam(options, paramDefs, 'weaveWidth');
    const weavePhase = getParam(options, paramDefs, 'weavePhase');

    const brickScale = Math.fround(brickSize / granularity);
    const weaveScale = Math.fround(weaveWidth / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Herringbone cell parity flips the diagonal weave direction per cell.
        const cellX = Math.floor(x / brickScale);
        const cellY = Math.floor(y / brickScale);
        const parity = (((cellX + cellY) % 2) + 2) % 2;
        const dir = parity === 0 ? 1 : -1;

        const diag = (x + dir * y) / weaveScale + weavePhase;
        const bucketRaw = Math.floor(diag);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
