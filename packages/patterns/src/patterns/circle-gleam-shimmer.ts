/**
 * circle-gleam-shimmer.ts — concentric center rings overlaid with a diagonal
 * gleam band that slides across the field. circles-rings batch (basic-149,
 * pgen#2934). The `gleam` phase param (-1..1) shifts a diagonal highlight band so a
 * bright glint sweeps over the rings. NO time math in the .frag — `gleam` is
 * host-resolved per frame; at gleam=0 the render is byte-identical to the static
 * branch (the glint band sits at its neutral diagonal position).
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

const PATTERN_NAME = 'circle-gleam-shimmer';
const PALETTE_SIZE = 8;
const BASE_CELL = 26;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  // Motion carrier — gleam phase -1..1. Default 0 (neutral = static).
  {
    type: 'slider',
    key: 'gleam',
    label: 'Gleam',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'gleamWidth',
    label: 'Gleam Width',
    min: 0.05,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.18,
  },
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Ring Color',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'gleamIndex',
    label: 'Gleam Color',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  gleam: {
    paramKey: 'gleam',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — bg + ring color + a brighter gleam color
export const circleGleamShimmer: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Circle Gleam Shimmer',
  description: 'Concentric rings with a diagonal gleam band that slides across them',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.6 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./circle-gleam-shimmer.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const gleam = getParam(options, paramDefs, 'gleam');
      const gleamWidth = getParam(options, paramDefs, 'gleamWidth');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      const gleamIndex = getParam(options, paramDefs, 'gleamIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_gleam: gleam,
        u_gleamWidth: gleamWidth,
        u_fgIndex: fgIndex,
        u_gleamIndex: gleamIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gleam = getParam(options, paramDefs, 'gleam');
    const gleamWidth = getParam(options, paramDefs, 'gleamWidth');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));
    const gleamIndex = Math.round(getParam(options, paramDefs, 'gleamIndex'));

    const cellScale = fr(BASE_CELL * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const litIdx = Math.min(fgIndex + 1, PALETTE_SIZE - 1);
    const gleamLit = Math.min(gleamIndex + 1, PALETTE_SIZE - 1);

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const invW = fr(1 / Math.max(1, width));

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const dy = fr(y - cy);
      const ny = fr(y * invW);
      for (let x = 0; x < width; x++) {
        const dx = fr(x - cx);
        const dist = fr(Math.sqrt(fr(fr(dx * dx) + fr(dy * dy))));
        const ring = Math.floor(fr(dist / cellScale));
        const baseLit = ((ring % 2) + 2) % 2 === 0;

        // Diagonal coordinate 0..~2 swept by the gleam phase.
        const diag = fr(fr(fr(x * invW) + ny) + gleam);
        const band = fr(diag - Math.floor(diag));
        const inGleam = band < gleamWidth;

        let idx: number;
        if (baseLit) {
          idx = inGleam ? gleamLit : litIdx;
        } else {
          idx = 0;
        }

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
