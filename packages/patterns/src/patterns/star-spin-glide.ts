/**
 * star-spin-glide.ts — a radial starburst of alternating angular wedges that
 * glide (rotate) around the center. crosses-stars-icons batch (basic-150, pgen#2934).
 *
 * The `glide` phase param (-1..1) rotates the wedge boundaries about the canvas
 * center. A sawtooth LFO sweeps `glide` so the rays appear to spin. NO time math
 * in the .frag — `glide` is host-resolved per frame; at glide=0 the render is
 * byte-identical to the static branch.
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

const PATTERN_NAME = 'star-spin-glide';
const PALETTE_SIZE = 8;
const BASE_WEDGES = 16;

const fr = Math.fround;
const TAU = fr(Math.PI * 2);

const paramDefs: ParamDef[] = [
  // Motion carrier — glide phase -1..1. Default 0 (neutral = static).
  {
    type: 'slider',
    key: 'glide',
    label: 'Glide',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'wedges',
    label: 'Ray Count',
    min: 6,
    max: 28,
    step: 2,
    defaultValue: BASE_WEDGES,
  },
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Ray Color',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 0,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  glide: {
    paramKey: 'glide',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: minimal-2 — bg + one fg ray color, wedges rotate
export const starSpinGlide: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Star Spin Glide',
  description: 'A radial starburst of angular wedges that glide around the center',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./star-spin-glide.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const glide = getParam(options, paramDefs, 'glide');
      const wedges = getParam(options, paramDefs, 'wedges');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        // granularity makes the rays finer/coarser (scales the wedge count).
        u_wedges: wedges * granularity,
        u_glide: glide,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const glide = getParam(options, paramDefs, 'glide');
    const wedges = getParam(options, paramDefs, 'wedges');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));

    const wedgeCount = fr(wedges * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const litIdx = Math.min(fgIndex + 1, PALETTE_SIZE - 1);

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const dy = fr(y - cy);
      for (let x = 0; x < width; x++) {
        const dx = fr(x - cx);
        // angle normalized to 0..1 then rotated by glide.
        const ang = fr(fr(Math.atan2(dy, dx)) / TAU);
        const rot = fr(ang + glide);
        const band = fr(rot * wedgeCount);
        const wedge = Math.floor(band);
        const parity = (((wedge % 2) + 2) % 2);
        const idx = parity === 0 ? litIdx : 0;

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
