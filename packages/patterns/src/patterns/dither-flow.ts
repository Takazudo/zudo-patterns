/**
 * dither-flow.ts — flowing ordered-dither field (animated GLSL pattern)
 *
 * print-halftone-dither family, batch basic-200 (Epic pgen#2960 Wave 6).
 *
 * A 4×4 ordered (Bayer) dither over a smooth diagonal ramp. A host-resolved
 * `flowPhase` slides the ramp across the canvas, so the dither pattern appears
 * to flow. NO time math in the shader — `flowPhase` is host-resolved per frame.
 * At flowPhase=0 (neutral) GPU and CPU outputs match pixel-for-pixel.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'dither-flow';

const PALETTE_SIZE = 8;
const BASE_PIXEL = 6; // base dither pixel size in px (folded by granularity)

// 4×4 Bayer matrix normalized to [0,1). Mirrors BAYER[] in the .frag exactly.
const BAYER = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
];

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'flowPhase',
    label: 'Flow Phase',
    min: -4,
    max: 4,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'rampScale',
    label: 'Ramp Scale',
    min: 0.5,
    max: 4,
    step: 0.1,
    defaultValue: 1.5,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  flowPhase: {
    paramKey: 'flowPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full ramp period per loop → seamless flow
  },
};

// scheme-mode: indexed — dithered between palette[0] (bg) and palette[6] (ink).
export const ditherFlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Dither Flow',
  description: 'Flowing ordered-dither field over a diagonal ramp',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one ramp + Bayer lookup per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./dither-flow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const flowPhase = getParam(options, paramDefs, 'flowPhase');
      const rampScale = getParam(options, paramDefs, 'rampScale');
      return {
        u_pixel: Math.fround(BASE_PIXEL / granularity),
        u_flowPhase: Math.fround(flowPhase),
        u_rampScale: Math.fround(rampScale),
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const flowPhase = getParam(options, paramDefs, 'flowPhase');
    const rampScale = getParam(options, paramDefs, 'rampScale');
    const pixel = BASE_PIXEL / granularity;

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const shortEdge = Math.min(width, height);
    const ink = colors[6];
    const bg = colors[0];

    for (let y = 0; y < height; y++) {
      const py = Math.floor(y / pixel);
      for (let x = 0; x < width; x++) {
        const px = Math.floor(x / pixel);

        // Diagonal ramp [0,1), shifted by the host-resolved flow phase.
        const t = (((px * pixel) + (py * pixel)) / shortEdge) * rampScale + flowPhase;
        const ramp = t - Math.floor(t);

        const bx = ((px % 4) + 4) % 4;
        const by = ((py % 4) + 4) % 4;
        const threshold = (BAYER[by * 4 + bx] + 0.5) / 16;

        const on = ramp > threshold ? 1 : 0;
        const c = on ? ink : bg;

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
