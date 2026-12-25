/**
 * check-glide-shift.ts — a two-color checkerboard gliding diagonally (animated
 * GLSL pattern). GLSL Animated Patterns — checks-plaids batch (basic-145, pgen#2944).
 *
 * Quantizes each pixel into a checker cell, then offsets the cell coordinate by
 * a host-resolved diagonal `slide` (in whole cells) so the entire board drifts
 * along the diagonal. A sawtooth LFO advances `slide` by exactly two cells (one
 * full light-dark period) per 4s loop, so the board returns to its starting
 * phase seamlessly. The shader contains NO time math — `slide` is resolved
 * host-side per frame.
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

const PATTERN_NAME = 'check-glide-shift';
const PALETTE_SIZE = 8;
const BASE_CELL = 48; // px at granularity 1 — matches u_baseCellScale fold

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  // Motion carrier — diagonal glide offset in cells. Host pre-resolves per frame.
  // Default 0 (neutral = static, Convention 2). NO time math in the shader.
  {
    type: 'slider',
    key: 'slide',
    label: 'Slide',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural — foreground check color (0..6 over fg palette slice 1..7).
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Check Color',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps `slide` by two whole cells per 4s loop — exactly one
 * light-dark period — so the board glides endlessly without a seam.
 */
const defaultModulations: Record<string, ParamModulation> = {
  slide: {
    paramKey: 'slide',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [2],
  },
};

// scheme-mode: minimal-2 — bg (palette[0]) + one fg check color
export const checkGlideShift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Check Glide Shift',
  description: 'A two-color checkerboard gliding diagonally by two whole cells per loop — endless seamless drift',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one floor + a couple arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./check-glide-shift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const slide = getParam(options, paramDefs, 'slide');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_slide: slide,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const slide = getParam(options, paramDefs, 'slide');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const recenter = fr(baseCellScale / cellScale);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const wpy = fr(fr(y - cy) + fr(cy * recenter));
      const cellfy = fr(fr(wpy / cellScale) + slide);
      const cy0 = Math.floor(cellfy);
      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(x - cx) + fr(cx * recenter));
        const cellfx = fr(fr(wpx / cellScale) + slide);
        const cx0 = Math.floor(cellfx);

        const parity = (((cx0 + cy0) % 2) + 2) % 2;
        const idx = parity === 0 ? 0 : Math.min(fgIndex + 1, PALETTE_SIZE - 1);

        const [r, g, b] = colors[idx];
        const o = (y * width + x) * 4;
        data[o] = r;
        data[o + 1] = g;
        data[o + 2] = b;
        data[o + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
