/**
 * halftone-dot-throb.ts — pulsing halftone dot grid (animated GLSL pattern)
 *
 * print-halftone-dither family, batch basic-200 (Epic pgen#2960 Wave 6).
 *
 * A regular grid of halftone dots whose radius throbs in/out with a
 * host-resolved phase param (`dotPhase`). Each cell picks a stable palette
 * color from its integer cell coords; the dot fills the cell when the phase
 * peaks. The shader contains NO time math — `dotPhase` is host-resolved per
 * frame. At dotPhase=0 (neutral) GPU and CPU outputs match pixel-for-pixel.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'halftone-dot-throb';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
const BASE_CELL = 36; // base dot-grid cell size in px (folded by granularity)

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved throb phase. Default 0 = static (Convention 2).
  {
    type: 'slider',
    key: 'dotPhase',
    label: 'Dot Phase',
    min: -TWO_PI,
    max: TWO_PI,
    step: 0.01,
    defaultValue: 0,
  },
  // Dot amplitude — how far the radius swings around its mid value.
  {
    type: 'slider',
    key: 'dotAmp',
    label: 'Dot Amplitude',
    min: 0,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.3,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  dotPhase: {
    paramKey: 'dotPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI], // one full throb cycle per loop
  },
};

// scheme-mode: indexed — dots cycle through palette[1..7], bg = palette[0].
export const halftoneDotThrob: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Halftone Dot Throb',
  description: 'Pulsing halftone dot grid — dots throb in and out',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one length() + a cos per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./halftone-dot-throb.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const dotPhase = getParam(options, paramDefs, 'dotPhase');
      const dotAmp = getParam(options, paramDefs, 'dotAmp');
      // Math.fround in the same order as the .frag consumes the uniforms.
      return {
        u_cell: Math.fround(BASE_CELL / granularity),
        u_dotPhase: Math.fround(dotPhase),
        u_dotAmp: Math.fround(dotAmp),
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const dotPhase = getParam(options, paramDefs, 'dotPhase');
    const dotAmp = getParam(options, paramDefs, 'dotAmp');
    const cell = BASE_CELL / granularity;

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    // Dot mid-radius (fraction of half-cell). Throb modulates around it.
    const baseR = 0.5;

    for (let y = 0; y < height; y++) {
      const cy = Math.floor(y / cell);
      const localY = (y - cy * cell) / cell - 0.5;
      for (let x = 0; x < width; x++) {
        const cx = Math.floor(x / cell);
        const localX = (x - cx * cell) / cell - 0.5;

        const dist = Math.sqrt(localX * localX + localY * localY) * 2;
        const radius = baseR + dotAmp * Math.cos(dotPhase);

        const idx = (y * width + x) * 4;
        if (dist <= radius) {
          const ci = (((cy * 3 + cx * 5) % 7) + 7) % 7 + 1;
          const [cr, cg, cb] = colors[ci];
          data[idx] = cr;
          data[idx + 1] = cg;
          data[idx + 2] = cb;
        } else {
          const [br, bg, bb] = colors[0];
          data[idx] = br;
          data[idx + 1] = bg;
          data[idx + 2] = bb;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
