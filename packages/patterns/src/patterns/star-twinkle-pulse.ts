/**
 * star-twinkle-pulse.ts — concentric starburst rings from the canvas center
 * that twinkle by pulsing their lit color brighter and back. crosses-stars-icons
 * batch (basic-150, pgen#2934). The `twinkle` phase param (-1..1) flips the lit rings
 * to a brighter accent color when it crosses zero, so the field blinks. The
 * field is centered on the canvas. NO time math in the .frag — `twinkle` is
 * host-resolved per frame; at twinkle>=0 the render is byte-identical to the
 * static branch.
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

const PATTERN_NAME = 'star-twinkle-pulse';
const PALETTE_SIZE = 8;
const BASE_CELL = 22;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  // Motion carrier — twinkle phase -1..1. Default 0 (neutral = static).
  {
    type: 'slider',
    key: 'twinkle',
    label: 'Twinkle',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Ring Color',
    min: 0,
    max: 5,
    step: 1,
    defaultValue: 0,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  twinkle: {
    paramKey: 'twinkle',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'square', rate: 2, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — bg + ring color that pulses to a brighter accent
export const starTwinklePulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Star Twinkle Pulse',
  description: 'Concentric starburst rings that twinkle by pulsing their lit color',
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
    loadFragSource: () => import('./star-twinkle-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const twinkle = getParam(options, paramDefs, 'twinkle');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_twinkle: twinkle,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const twinkle = getParam(options, paramDefs, 'twinkle');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));

    const cellScale = fr(BASE_CELL * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const litIdx = Math.min(fgIndex + 1, PALETTE_SIZE - 1);
    const brightIdx = Math.min(fgIndex + 2, PALETTE_SIZE - 1);
    const ringIdx = twinkle >= 0 ? litIdx : brightIdx;

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const dy = fr(y - cy);
      for (let x = 0; x < width; x++) {
        const dx = fr(x - cx);
        const dist = fr(Math.sqrt(fr(fr(dx * dx) + fr(dy * dy))));
        const ring = Math.floor(fr(dist / cellScale));
        const parity = (((ring % 2) + 2) % 2);
        const idx = parity === 0 ? ringIdx : 0;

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
