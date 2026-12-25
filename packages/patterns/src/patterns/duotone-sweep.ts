/**
 * duotone-sweep.ts — sweeping duotone band (animated GLSL pattern)
 *
 * print-halftone-dither family, batch basic-200 (Epic pgen#2960 Wave 6).
 *
 * A duotone (two-ink) field built from a banded gradient; the band boundary
 * sweeps across the canvas with a host-resolved `sweepPhase`, mapping each
 * region to the shadow or highlight ink. NO time math in the shader —
 * `sweepPhase` is host-resolved per frame. At sweepPhase=0 (neutral) GPU and
 * CPU outputs match pixel-for-pixel.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'duotone-sweep';

const PALETTE_SIZE = 8;
const BASE_BANDS = 6; // base band count across the short edge (scaled by granularity)

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'sweepPhase',
    label: 'Sweep Phase',
    min: -2,
    max: 2,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'split',
    label: 'Tone Split',
    min: 0.1,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.5,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  sweepPhase: {
    paramKey: 'sweepPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // sweep one full band period per loop → seamless
  },
};

// scheme-mode: indexed — duotone shadow = palette[1], highlight = palette[4].
export const duotoneSweep: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Duotone Sweep',
  description: 'Sweeping duotone band between shadow and highlight inks',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one gradient + fract threshold per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./duotone-sweep.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const sweepPhase = getParam(options, paramDefs, 'sweepPhase');
      const split = getParam(options, paramDefs, 'split');
      return {
        u_bands: Math.fround(BASE_BANDS * granularity),
        u_sweepPhase: Math.fround(sweepPhase),
        u_split: Math.fround(split),
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const sweepPhase = getParam(options, paramDefs, 'sweepPhase');
    const split = getParam(options, paramDefs, 'split');
    const bands = BASE_BANDS * granularity;

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const shortEdge = Math.min(width, height);
    const shadow = colors[1];
    const highlight = colors[4];

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Diagonal banded gradient swept by the host-resolved phase.
        const t = ((x + y) / (shortEdge * 2)) * bands + sweepPhase;
        const local = t - Math.floor(t);

        const c = local < split ? shadow : highlight;

        const idx = (y * width + x) * 4;
        data[idx] = c[0];
        data[idx + 1] = c[1];
        data[idx + 2] = c[2];
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
