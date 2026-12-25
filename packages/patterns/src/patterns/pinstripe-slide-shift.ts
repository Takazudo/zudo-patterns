/**
 * pinstripe-slide-shift.ts — interleaved pinstripes sliding opposite ways (animated GLSL pattern)
 *
 * Batch 142 — stripes-lines +8 (animated), Basics Wave 1 (epic pgen#2934).
 *
 * Vertical pinstripes split into two interleaved sets by row parity; a
 * host-resolved phase param (`slidePhase`) shifts even rows one way and odd
 * rows the other, so the two stripe sets slide past each other. The shader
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

const PATTERN_NAME = 'pinstripe-slide-shift';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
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
  // Pinstripe period in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'stripeWidth',
    label: 'Stripe Width',
    min: 6,
    max: 80,
    step: 1,
    defaultValue: 18,
  },
  // Height (in pixels) of each interleaved row band (at granularity 1).
  {
    type: 'slider',
    key: 'rowHeight',
    label: 'Row Height',
    min: 6,
    max: 120,
    step: 1,
    defaultValue: 40,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps slidePhase across one full palette cycle per 4s loop
 * (depth = PALETTE_SIZE bands) → the two stripe sets slide one color period
 * and wrap seamlessly (`loopable: true`).
 */
const defaultModulations: Record<string, ParamModulation> = {
  slidePhase: {
    paramKey: 'slidePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — pinstripes cycle through palette[0..7]
export const pinstripeSlideShift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Pinstripe Slide Shift',
  description: 'Interleaved pinstripe rows sliding past each other — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': two floor()s + a couple mul/add per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./pinstripe-slide-shift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const slidePhase = getParam(options, paramDefs, 'slidePhase');
      const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
      const rowHeight = getParam(options, paramDefs, 'rowHeight');

      const stripeScale = Math.fround(stripeWidth / granularity);
      const rowScale = Math.fround(rowHeight / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_stripeScale: stripeScale,
        u_rowScale: rowScale,
        u_slidePhase: slidePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
    const rowHeight = getParam(options, paramDefs, 'rowHeight');
    const slidePhase = getParam(options, paramDefs, 'slidePhase');

    const stripeScale = Math.fround(stripeWidth / granularity);
    const rowScale = Math.fround(rowHeight / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // Row parity selects slide direction: even +phase, odd −phase.
      const rowParity = Math.floor(y / rowScale) % 2;
      const dir = rowParity === 0 ? 1 : -1;
      for (let x = 0; x < width; x++) {
        const band = x / stripeScale + dir * slidePhase;
        const bucketRaw = Math.floor(band);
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
