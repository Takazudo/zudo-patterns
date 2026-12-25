/**
 * diamond-gleam-shimmer.ts — diamond grid with a diagonal gleam/shimmer sweep.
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

const PATTERN_NAME = 'diamond-gleam-shimmer';
const PALETTE_SIZE = 8;
const BASE_CELL = 40;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'shimmer',
    label: 'Shimmer',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Color A',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'fgIndex2',
    label: 'Color B',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  shimmer: {
    paramKey: 'shimmer',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: minimal-2
export const diamondGleamShimmer: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Diamond Gleam Shimmer',
  description: 'Diamond grid with a diagonal gleam/shimmer sweep cycling between two fg colors',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1.0, composite_4_p75_ms: 2.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./diamond-gleam-shimmer.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const shimmer = getParam(options, paramDefs, 'shimmer');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      const fgIndex2 = getParam(options, paramDefs, 'fgIndex2');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_shimmer: shimmer,
        u_fgIndex: fgIndex,
        u_fgIndex2: fgIndex2,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const shimmer = getParam(options, paramDefs, 'shimmer');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));
    const fgIndex2 = Math.round(getParam(options, paramDefs, 'fgIndex2'));

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const litIdx1 = Math.min(fgIndex + 1, PALETTE_SIZE - 1);
    const litIdx2 = Math.min(fgIndex2 + 1, PALETTE_SIZE - 1);

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const recenter = fr(baseCellScale / cellScale);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const wpy = fr(fr(y - cy) + fr(cy * recenter));
      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(x - cx) + fr(cx * recenter));

        const du = fr(fr(wpx + wpy) / cellScale);
        const dv = fr(fr(wpx - wpy) / cellScale);
        const col = Math.floor(du);
        const row = Math.floor(dv);
        const parity = (((col + row) % 2) + 2) % 2;

        // Shimmer selects between two fg colors based on diagonal coord
        const diag = fr(du + dv);
        const shimmerVal = fr(Math.sin(fr(fr(diag * fr(3.14159)) * fr(0.5)) + fr(shimmer * fr(3.14159))));
        const colorPick = shimmerVal > 0 ? litIdx1 : litIdx2;
        const idx = parity === 0 ? 0 : colorPick;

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
