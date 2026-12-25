/**
 * wave-ripple-warp.ts — a grid warped by a radial ripple so square cells bow
 * outward in concentric waves. waves-scallops batch (basic-148, pgen#2934). The
 * `warp` phase param (-1..1) advances the ripple so it pulses outward.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'wave-ripple-warp';
const PALETTE_SIZE = 8;
const BASE_CELL = 40;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  // Motion carrier — ripple warp phase -1..1. Default 0 (neutral = static).
  {
    type: 'slider',
    key: 'warp',
    label: 'Warp',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'warpAmp',
    label: 'Warp Amount',
    min: 0.05,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.3,
  },
  {
    type: 'slider',
    key: 'rippleFreq',
    label: 'Ripple Frequency',
    min: 0.5,
    max: 4,
    step: 0.1,
    defaultValue: 1.5,
  },
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Cell Color',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 0,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  warp: {
    paramKey: 'warp',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'triangle', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: minimal-2 — bg + one fg cell color, grid ripples outward
export const waveRippleWarp: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Wave Ripple Warp',
  description: 'A checker grid warped by a radial ripple that pulses outward',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.9, composite_4_p75_ms: 1.8 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./wave-ripple-warp.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const warp = getParam(options, paramDefs, 'warp');
      const warpAmp = getParam(options, paramDefs, 'warpAmp');
      const rippleFreq = getParam(options, paramDefs, 'rippleFreq');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_warp: warp,
        u_warpAmp: warpAmp,
        u_rippleFreq: rippleFreq,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const warp = getParam(options, paramDefs, 'warp');
    const warpAmp = getParam(options, paramDefs, 'warpAmp');
    const rippleFreq = getParam(options, paramDefs, 'rippleFreq');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const litIdx = Math.min(fgIndex + 1, PALETTE_SIZE - 1);

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const recenter = fr(baseCellScale / cellScale);
    const warpPhase = fr(warp * fr(6.2831855));
    const TWO_PI = fr(6.2831855);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const wpy = fr(fr(y - cy) + fr(cy * recenter));
      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(x - cx) + fr(cx * recenter));
        const ndx = fr(wpx / cellScale);
        const ndy = fr(wpy / cellScale);
        const radius = fr(Math.sqrt(fr(fr(ndx * ndx) + fr(ndy * ndy))));
        const ripple = fr(Math.sin(fr(fr(radius * rippleFreq) * TWO_PI - warpPhase)) * warpAmp);
        const ux = fr(ndx + ripple);
        const uy = fr(ndy + ripple);
        const cxi = Math.floor(ux);
        const cyi = Math.floor(uy);
        const parity = (((cxi + cyi) % 2) + 2) % 2;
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
