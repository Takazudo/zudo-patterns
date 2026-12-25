/**
 * screen-angle-rotate.ts — rotating halftone line screen (animated GLSL pattern)
 *
 * print-halftone-dither family, batch basic-200 (Epic pgen#2960 Wave 6).
 *
 * A classic print line-screen whose ruling angle rotates with a host-resolved
 * `anglePhase`. The screen is sampled as a thresholded cosine of the rotated
 * coordinate, producing rotating halftone lines. NO time math in the shader —
 * `anglePhase` is host-resolved per frame. At anglePhase=0 (neutral) GPU and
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

const PATTERN_NAME = 'screen-angle-rotate';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
const BASE_RULING = 10; // base line-screen ruling in px (folded by granularity)

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'anglePhase',
    label: 'Angle Phase',
    min: -TWO_PI,
    max: TWO_PI,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'dotGain',
    label: 'Dot Gain',
    min: 0,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.0,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  anglePhase: {
    paramKey: 'anglePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI], // one full rotation per loop
  },
};

// scheme-mode: indexed — screen lines use palette[5] over palette[0] (bg).
export const screenAngleRotate: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Screen Angle Rotate',
  description: 'Rotating halftone line screen at a drifting ruling angle',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one rotate + cos + threshold per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./screen-angle-rotate.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const anglePhase = getParam(options, paramDefs, 'anglePhase');
      const dotGain = getParam(options, paramDefs, 'dotGain');
      return {
        u_ruling: Math.fround(BASE_RULING / granularity),
        u_anglePhase: Math.fround(anglePhase),
        u_dotGain: Math.fround(dotGain),
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const anglePhase = getParam(options, paramDefs, 'anglePhase');
    const dotGain = getParam(options, paramDefs, 'dotGain');
    const ruling = BASE_RULING / granularity;

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const ink = colors[5];
    const bg = colors[0];
    const ca = Math.cos(anglePhase);
    const sa = Math.sin(anglePhase);
    const TWO_PI_LOCAL = TWO_PI;
    const threshold = dotGain; // higher gain = thicker lines

    for (let y = 0; y < height; y++) {
      const py = y - height / 2;
      for (let x = 0; x < width; x++) {
        const px = x - width / 2;

        // Rotate the sample coordinate by the screen angle, then rule it.
        const u = px * ca - py * sa;
        const screen = 0.5 + 0.5 * Math.cos((u / ruling) * TWO_PI_LOCAL);

        const on = screen > 0.5 - threshold ? 1 : 0;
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
