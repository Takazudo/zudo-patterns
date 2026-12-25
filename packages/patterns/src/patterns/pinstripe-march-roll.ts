/**
 * pinstripe-march-roll.ts — thin pinstripes that roll sideways (animated GLSL pattern)
 *
 * Batch 276 — stripes-lines +5 (animated).
 *
 * Narrow vertical pinstripe lines (a small colored line + wide background gap)
 * whose band coordinate is offset by a host-resolved phase param (`rollPhase`),
 * so the lines roll horizontally. The shader contains NO time math — `rollPhase`
 * is host-resolved per frame (default 0 ⇒ static output matching the CPU
 * u_modActive==0.0 branch).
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

const PATTERN_NAME = 'pinstripe-march-roll';

const PALETTE_SIZE = 8;
// Number of foreground line colors (palette[1..7]).
const FG_COUNT = PALETTE_SIZE - 1;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Band-coordinate offset added to the pinstripe coordinate. Host runs
  // resolveModulatedParams BEFORE buildUniforms/generate(); this already holds
  // the per-frame value. Default MUST be 0 (neutral = static, Convention 2).
  {
    type: 'slider',
    key: 'rollPhase',
    label: 'Roll Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Pinstripe period in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'stripeWidth',
    label: 'Stripe Width',
    min: 8,
    max: 80,
    step: 1,
    defaultValue: 24,
  },
  // Fraction of each period that is the colored line (rest is background).
  {
    type: 'slider',
    key: 'lineFrac',
    label: 'Line Width',
    min: 0.05,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.25,
  },
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sawtooth LFO ramps rollPhase across exactly one fg-color cycle per 4s loop
 * (depth = FG_COUNT bands), so the pinstripes roll one full color period and
 * wrap seamlessly (`loopable: true`).
 */
const defaultModulations: Record<string, ParamModulation> = {
  rollPhase: {
    paramKey: 'rollPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [FG_COUNT],
  },
};

// scheme-mode: indexed — thin lines cycle through palette[1..7] on palette[0] bg
export const pinstripeMarchRoll: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Pinstripe March Roll',
  description: 'Thin pinstripes rolling sideways — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of mul/add + one floor() + a threshold per pixel.
  // Estimated until C2 audit re-runs
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./pinstripe-march-roll.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const rollPhase = getParam(options, paramDefs, 'rollPhase');
      const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
      const lineFrac = getParam(options, paramDefs, 'lineFrac');

      // Same fold order as generate(): period shrinks as granularity grows.
      const stripeScale = Math.fround(stripeWidth / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_stripeScale: stripeScale,
        u_lineFrac: lineFrac,
        u_rollPhase: rollPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
    const lineFrac = getParam(options, paramDefs, 'lineFrac');
    const rollPhase = getParam(options, paramDefs, 'rollPhase');

    const stripeScale = Math.fround(stripeWidth / granularity);

    const bg = hexToRgb(paletteAt(colorScheme, 0));
    const lineColors: [number, number, number][] = [];
    for (let i = 1; i < PALETTE_SIZE; i++) {
      lineColors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Band coordinate along the stripe normal, plus host-resolved roll.
        const band = x / stripeScale + rollPhase;
        const frac = band - Math.floor(band);

        let cr: number;
        let cg: number;
        let cb: number;
        if (frac < lineFrac) {
          const bucketRaw = Math.floor(band);
          const bucket = ((bucketRaw % FG_COUNT) + FG_COUNT) % FG_COUNT;
          [cr, cg, cb] = lineColors[bucket];
        } else {
          [cr, cg, cb] = bg;
        }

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
