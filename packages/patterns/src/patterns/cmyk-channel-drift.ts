/**
 * cmyk-channel-drift.ts — drifting CMYK channel separation (animated GLSL pattern)
 *
 * print-halftone-dither family, batch basic-200 (Epic pgen#2960 Wave 6).
 *
 * Three offset color-channel bands (modeled on a misregistered CMYK print)
 * drift apart and back as the host-resolved `driftPhase` advances. Each
 * channel's stripes shift by a phase-scaled offset. NO time math in the
 * shader — `driftPhase` is host-resolved per frame. At driftPhase=0 (neutral)
 * GPU and CPU outputs match pixel-for-pixel.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'cmyk-channel-drift';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
const BASE_BAND = 24; // base stripe width in px (folded by granularity)

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -TWO_PI,
    max: TWO_PI,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'driftAmount',
    label: 'Drift Amount',
    min: 0,
    max: 16,
    step: 0.5,
    defaultValue: 8,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: indexed — channels map to palette[1], palette[3], palette[5].
export const cmykChannelDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'CMYK Channel Drift',
  description: 'Misregistered CMYK channels drifting apart and back',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': three sin() bands + adds per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./cmyk-channel-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const driftAmount = getParam(options, paramDefs, 'driftAmount');
      return {
        u_band: Math.fround(BASE_BAND / granularity),
        u_driftPhase: Math.fround(driftPhase),
        u_driftAmount: Math.fround(driftAmount),
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const driftPhase = getParam(options, paramDefs, 'driftPhase');
    const driftAmount = getParam(options, paramDefs, 'driftAmount');
    const band = BASE_BAND / granularity;

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const drift = driftAmount * Math.sin(driftPhase);
    const chan = [colors[1], colors[3], colors[5]];

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Each channel samples a horizontally-drifted stripe lattice.
        let r = 0;
        let g = 0;
        let b = 0;
        for (let c = 0; c < 3; c++) {
          const off = (c - 1) * drift;
          const s = Math.floor((x + off) / band) + Math.floor(y / band);
          const on = (((s % 2) + 2) % 2) === 0 ? 1 : 0;
          if (on) {
            r += chan[c][0];
            g += chan[c][1];
            b += chan[c][2];
          }
        }
        const idx = (y * width + x) * 4;
        data[idx] = Math.min(255, r);
        data[idx + 1] = Math.min(255, g);
        data[idx + 2] = Math.min(255, b);
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
