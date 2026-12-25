/**
 * moire-shift-grid.ts — two superimposed line grids beating into a shifting moiré (animated GLSL pattern)
 *
 * Batch 281 — optical-illusions +5 (animated).
 *
 * Two fine line grids are superimposed at a small angular offset (`skew`). One
 * grid's coordinate is offset by a host-resolved phase param (`shiftPhase`), so
 * the interference (moiré) fringes drift across the canvas. The shader contains
 * NO time math — `shiftPhase` is host-resolved per frame (default 0 ⇒ static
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

const PATTERN_NAME = 'moire-shift-grid';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Shift of the second grid's coordinate. Host runs resolveModulatedParams
  // BEFORE buildUniforms/generate(); this already holds the per-frame value.
  // Default MUST be 0 (neutral = static, Convention 2).
  {
    type: 'slider',
    key: 'shiftPhase',
    label: 'Shift Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Line period in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 4,
    max: 60,
    step: 1,
    defaultValue: 14,
  },
  // Angular offset (radians) between the two grids — controls moiré coarseness.
  {
    type: 'slider',
    key: 'skew',
    label: 'Skew',
    min: 0.02,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.12,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps shiftPhase across exactly one palette cycle per 4s loop
 * (depth = PALETTE_SIZE bands), so the moiré fringes drift one full color period
 * and wrap seamlessly (`loopable: true`).
 */
const defaultModulations: Record<string, ParamModulation> = {
  shiftPhase: {
    paramKey: 'shiftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — moiré bands cycle through palette[0..7]
export const moireShiftGrid: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Moiré Shift Grid',
  description: 'Two line grids beating into a drifting moiré interference',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of trig + add + one floor() per pixel, no loops/fbm.
  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./moire-shift-grid.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const shiftPhase = getParam(options, paramDefs, 'shiftPhase');
      const lineWidth = getParam(options, paramDefs, 'lineWidth');
      const skew = getParam(options, paramDefs, 'skew');

      // Same fold order as generate(): period shrinks as granularity grows.
      const gridScale = Math.fround(lineWidth / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_gridScale: gridScale,
        u_skew: skew,
        u_shiftPhase: shiftPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const skew = getParam(options, paramDefs, 'skew');
    const shiftPhase = getParam(options, paramDefs, 'shiftPhase');

    const gridScale = Math.fround(lineWidth / granularity);
    const cosS = Math.cos(skew);
    const sinS = Math.sin(skew);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const a = x / gridScale;
        const bx = x * cosS - y * sinS;
        const b = bx / gridScale + shiftPhase;
        const beat = a + b;

        const bucketRaw = Math.floor(beat);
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
