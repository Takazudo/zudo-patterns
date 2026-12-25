/**
 * diamond-ripple-warp.ts — diamond grid with radial ripple distortion.
 * triangles-diamonds batch (basic-146, pgen#2934).
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'diamond-ripple-warp';
const PALETTE_SIZE = 8;
const BASE_CELL = 42;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ripple',
    label: 'Ripple',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'rippleAmp',
    label: 'Ripple Amount',
    min: 0.0,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.2,
  },
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Diamond Color',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 0,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  ripple: {
    paramKey: 'ripple',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: minimal-2
export const diamondRippleWarp: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Diamond Ripple Warp',
  description: 'Diamond grid with a radial ripple distortion driven by a phase shift',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1.2, composite_4_p75_ms: 2.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./diamond-ripple-warp.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const ripple = getParam(options, paramDefs, 'ripple');
      const rippleAmp = getParam(options, paramDefs, 'rippleAmp');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_ripple: ripple,
        u_rippleAmp: rippleAmp,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const ripple = getParam(options, paramDefs, 'ripple');
    const rippleAmp = getParam(options, paramDefs, 'rippleAmp');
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
    const ripplePhase = fr(ripple * fr(6.2832));

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const dy = fr(y - cy);
      for (let x = 0; x < width; x++) {
        const dx = fr(x - cx);
        const dist = fr(Math.sqrt(fr(dx * dx + dy * dy)));
        const distNorm = fr(dist / baseCellScale);
        const warpAngle = fr(distNorm * fr(3.0) + ripplePhase);
        const warpAmt = fr(rippleAmp * baseCellScale);
        const warpX = fr(warpAmt * Math.sin(warpAngle));
        const warpY = fr(warpAmt * Math.cos(warpAngle));

        const wx = fr(fr(fr(x + warpX) - cx) + fr(cx * recenter));
        const wy = fr(fr(fr(y + warpY) - cy) + fr(cy * recenter));

        const du = fr(fr(wx + wy) / cellScale);
        const dv = fr(fr(wx - wy) / cellScale);
        const col = Math.floor(du);
        const row = Math.floor(dv);
        const parity = (((col + row) % 2) + 2) % 2;
        const idx = parity === 0 ? 0 : litIdx;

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
