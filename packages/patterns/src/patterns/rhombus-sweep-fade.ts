/**
 * rhombus-sweep-fade.ts — rhombus tessellation with a sweep/fade animation.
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

const PATTERN_NAME = 'rhombus-sweep-fade';
const PALETTE_SIZE = 8;
const BASE_CELL = 44;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'sweep',
    label: 'Sweep',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'shear',
    label: 'Shear',
    min: 0.2,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.4,
  },
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Rhombus Color',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 0,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  sweep: {
    paramKey: 'sweep',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: minimal-2
export const rhombusSweepFade: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Rhombus Sweep Fade',
  description: 'Rhombus tessellation with a horizontal sweep animation driven by a phase',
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
    loadFragSource: () => import('./rhombus-sweep-fade.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const sweep = getParam(options, paramDefs, 'sweep');
      const shear = getParam(options, paramDefs, 'shear');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_sweep: sweep,
        u_shear: shear,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const sweep = getParam(options, paramDefs, 'sweep');
    const shear = getParam(options, paramDefs, 'shear');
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
    const sweepOffset = fr(sweep * cellScale);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const wpy = fr(fr(y - cy) + fr(cy * recenter));
      const row = Math.floor(fr(wpy / cellScale));
      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(x - cx) + fr(cx * recenter));
        // Sheared grid: gx = x - y*shear
        const gx = fr(wpx - fr(wpy * shear));
        const eff_x = fr(gx - sweepOffset);
        const col = Math.floor(fr(eff_x / cellScale));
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
