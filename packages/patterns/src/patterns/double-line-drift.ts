/**
 * double-line-drift.ts — paired double-rule lines that drift sideways (animated GLSL pattern)
 *
 * Batch 276 — stripes-lines +5 (animated).
 *
 * Each period holds TWO thin vertical rules close together (a "double line"),
 * separated by a small inner gap. A host-resolved phase param (`driftPhase`)
 * offsets the pair coordinate, so the double-lines drift sideways. The shader
 * contains NO time math — `driftPhase` is host-resolved per frame (default 0 ⇒
 * static output matching the CPU u_modActive==0.0 branch).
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

const PATTERN_NAME = 'double-line-drift';

const PALETTE_SIZE = 8;
// Number of foreground rule colors (palette[1..7]).
const FG_COUNT = PALETTE_SIZE - 1;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Pair-coordinate offset added to the rule coordinate. Host runs
  // resolveModulatedParams BEFORE buildUniforms/generate(); this already holds
  // the per-frame value. Default MUST be 0 (neutral = static, Convention 2).
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Pair period in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'stripeWidth',
    label: 'Pair Spacing',
    min: 12,
    max: 100,
    step: 1,
    defaultValue: 40,
  },
  // Fraction of each period that each rule occupies.
  {
    type: 'slider',
    key: 'lineFrac',
    label: 'Rule Width',
    min: 0.03,
    max: 0.25,
    step: 0.01,
    defaultValue: 0.1,
  },
  // Fractional offset of the second rule within the period (the inner gap).
  {
    type: 'slider',
    key: 'gap',
    label: 'Inner Gap',
    min: 0.2,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.3,
  },
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sawtooth LFO ramps driftPhase across exactly one fg-color cycle per 4s loop
 * (depth = FG_COUNT pair units), so the double-lines drift one full color
 * period and wrap seamlessly (`loopable: true`).
 */
const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [FG_COUNT],
  },
};

// scheme-mode: indexed — paired rules cycle palette[1..7] on palette[0] bg
export const doubleLineDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Double Line Drift',
  description: 'Paired double-rule lines drifting sideways — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one floor()/frac() + two threshold tests per pixel, no loops.
  // Estimated until C2 audit re-runs
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./double-line-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
      const lineFrac = getParam(options, paramDefs, 'lineFrac');
      const gap = getParam(options, paramDefs, 'gap');

      // Same fold order as generate(): period shrinks as granularity grows.
      const pairScale = Math.fround(stripeWidth / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_pairScale: pairScale,
        u_lineFrac: lineFrac,
        u_gap: gap,
        u_driftPhase: driftPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
    const lineFrac = getParam(options, paramDefs, 'lineFrac');
    const gap = getParam(options, paramDefs, 'gap');
    const driftPhase = getParam(options, paramDefs, 'driftPhase');

    const pairScale = Math.fround(stripeWidth / granularity);

    const bg = hexToRgb(paletteAt(colorScheme, 0));
    const ruleColors: [number, number, number][] = [];
    for (let i = 1; i < PALETTE_SIZE; i++) {
      ruleColors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Pair coordinate along the stripe normal, plus host-resolved drift.
        const band = x / pairScale + driftPhase;
        const frac = band - Math.floor(band);
        const rule1 = frac < lineFrac;
        const rule2 = frac >= gap && frac < gap + lineFrac;

        let cr: number;
        let cg: number;
        let cb: number;
        if (rule1 || rule2) {
          const bucketF = Math.floor(band);
          const bucket = ((bucketF % FG_COUNT) + FG_COUNT) % FG_COUNT;
          [cr, cg, cb] = ruleColors[bucket];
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
