/**
 * rule-line-scroll.ts — horizontal ruled lines that scroll vertically (animated GLSL pattern)
 *
 * Batch 276 — stripes-lines +5 (animated).
 *
 * Thin horizontal ruled lines (ledger/notebook style — a small colored rule + a
 * wide background gap) whose row coordinate is offset by a host-resolved phase
 * param (`scrollPhase`), so the rules scroll vertically. The shader contains NO
 * time math — `scrollPhase` is host-resolved per frame (default 0 ⇒ static
 * output matching the CPU u_modActive==0.0 branch).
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

const PATTERN_NAME = 'rule-line-scroll';

const PALETTE_SIZE = 8;
// Number of foreground rule colors (palette[1..7]).
const FG_COUNT = PALETTE_SIZE - 1;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Row-coordinate offset added to the rule coordinate. Host runs
  // resolveModulatedParams BEFORE buildUniforms/generate(); this already holds
  // the per-frame value. Default MUST be 0 (neutral = static, Convention 2).
  {
    type: 'slider',
    key: 'scrollPhase',
    label: 'Scroll Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Rule period in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'stripeWidth',
    label: 'Rule Spacing',
    min: 10,
    max: 100,
    step: 1,
    defaultValue: 32,
  },
  // Fraction of each period that is the colored rule (rest is background).
  {
    type: 'slider',
    key: 'lineFrac',
    label: 'Rule Width',
    min: 0.04,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.18,
  },
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sawtooth LFO ramps scrollPhase across exactly one fg-color cycle per 4s loop
 * (depth = FG_COUNT bands), so the rules scroll one full color period and wrap
 * seamlessly (`loopable: true`).
 */
const defaultModulations: Record<string, ParamModulation> = {
  scrollPhase: {
    paramKey: 'scrollPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [FG_COUNT],
  },
};

// scheme-mode: indexed — thin rules cycle through palette[1..7] on palette[0] bg
export const ruleLineScroll: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Rule Line Scroll',
  description: 'Horizontal ruled lines scrolling vertically — minimal GPU cost',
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
    loadFragSource: () => import('./rule-line-scroll.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const scrollPhase = getParam(options, paramDefs, 'scrollPhase');
      const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
      const lineFrac = getParam(options, paramDefs, 'lineFrac');

      // Same fold order as generate(): period shrinks as granularity grows.
      const ruleScale = Math.fround(stripeWidth / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_ruleScale: ruleScale,
        u_lineFrac: lineFrac,
        u_scrollPhase: scrollPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
    const lineFrac = getParam(options, paramDefs, 'lineFrac');
    const scrollPhase = getParam(options, paramDefs, 'scrollPhase');

    const ruleScale = Math.fround(stripeWidth / granularity);

    const bg = hexToRgb(paletteAt(colorScheme, 0));
    const ruleColors: [number, number, number][] = [];
    for (let i = 1; i < PALETTE_SIZE; i++) {
      ruleColors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // Row coordinate along the vertical normal, plus host-resolved scroll.
      const band = y / ruleScale + scrollPhase;
      const frac = band - Math.floor(band);

      let cr: number;
      let cg: number;
      let cb: number;
      if (frac < lineFrac) {
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % FG_COUNT) + FG_COUNT) % FG_COUNT;
        [cr, cg, cb] = ruleColors[bucket];
      } else {
        [cr, cg, cb] = bg;
      }

      for (let x = 0; x < width; x++) {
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
