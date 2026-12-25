/**
 * hatch-slide-shift.ts — diagonal crosshatch lines that slide (animated GLSL pattern)
 *
 * Batch 276 — stripes-lines +5 (animated).
 *
 * Two families of thin diagonal hatch lines — one along (x+y), one along (x−y)
 * — crossing to form a crosshatch. A host-resolved phase param (`slidePhase`)
 * offsets both hatch coordinates, so the whole crosshatch slides. The shader
 * contains NO time math — `slidePhase` is host-resolved per frame (default 0 ⇒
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

const PATTERN_NAME = 'hatch-slide-shift';

const PALETTE_SIZE = 8;
// Number of foreground hatch colors (palette[1..7]).
const FG_COUNT = PALETTE_SIZE - 1;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Hatch-coordinate offset added to both diagonal families. Host runs
  // resolveModulatedParams BEFORE buildUniforms/generate(); this already holds
  // the per-frame value. Default MUST be 0 (neutral = static, Convention 2).
  {
    type: 'slider',
    key: 'slidePhase',
    label: 'Slide Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Hatch period in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'stripeWidth',
    label: 'Hatch Spacing',
    min: 10,
    max: 90,
    step: 1,
    defaultValue: 30,
  },
  // Fraction of each period that is the colored hatch line.
  {
    type: 'slider',
    key: 'lineFrac',
    label: 'Hatch Width',
    min: 0.05,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.22,
  },
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sawtooth LFO ramps slidePhase across exactly one fg-color cycle per 4s loop
 * (depth = FG_COUNT hatch units), so the crosshatch slides one full color
 * period and wraps seamlessly (`loopable: true`).
 */
const defaultModulations: Record<string, ParamModulation> = {
  slidePhase: {
    paramKey: 'slidePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [FG_COUNT],
  },
};

// scheme-mode: indexed — crosshatch lines cycle palette[1..7] on palette[0] bg
export const hatchSlideShift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Hatch Slide Shift',
  description: 'Diagonal crosshatch lines sliding across the field',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': two floor()/frac() + threshold per pixel, no loops/fbm.
  // Estimated until C2 audit re-runs
  perfScore: {
    reference: { isolated_p75_ms: 0.9, composite_4_p75_ms: 1.6 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./hatch-slide-shift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const slidePhase = getParam(options, paramDefs, 'slidePhase');
      const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
      const lineFrac = getParam(options, paramDefs, 'lineFrac');

      // Same fold order as generate(): period shrinks as granularity grows.
      const hatchScale = Math.fround(stripeWidth / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_hatchScale: hatchScale,
        u_lineFrac: lineFrac,
        u_slidePhase: slidePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
    const lineFrac = getParam(options, paramDefs, 'lineFrac');
    const slidePhase = getParam(options, paramDefs, 'slidePhase');

    const hatchScale = Math.fround(stripeWidth / granularity);

    const bg = hexToRgb(paletteAt(colorScheme, 0));
    const hatchColors: [number, number, number][] = [];
    for (let i = 1; i < PALETTE_SIZE; i++) {
      hatchColors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Two diagonal families: (x+y) and (x−y), both offset by slidePhase.
        const bandA = (x + y) / hatchScale + slidePhase;
        const bandB = (x - y) / hatchScale + slidePhase;
        const fracA = bandA - Math.floor(bandA);
        const fracB = bandB - Math.floor(bandB);
        const lineA = fracA < lineFrac;
        const lineB = fracB < lineFrac;

        let cr: number;
        let cg: number;
        let cb: number;
        if (lineA || lineB) {
          // A wins ties (matches the shader's `lineA ? floor(bandA) : ...`).
          const bucketF = lineA ? Math.floor(bandA) : Math.floor(bandB);
          const bucket = ((bucketF % FG_COUNT) + FG_COUNT) % FG_COUNT;
          [cr, cg, cb] = hatchColors[bucket];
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
