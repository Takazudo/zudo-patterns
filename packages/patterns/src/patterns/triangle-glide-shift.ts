/**
 * triangle-glide-shift.ts — equilateral triangle grid that glides/shifts
 * horizontally. The `shift` phase param (-1..1) drives the horizontal offset.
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

const PATTERN_NAME = 'triangle-glide-shift';
const PALETTE_SIZE = 8;
const BASE_CELL = 48;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'shift',
    label: 'Shift',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Triangle Color',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 0,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  shift: {
    paramKey: 'shift',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: minimal-2
export const triangleGlideShift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Triangle Glide Shift',
  description: 'Equilateral triangle grid that glides horizontally driven by a phase shift',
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
    loadFragSource: () => import('./triangle-glide-shift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const shift = getParam(options, paramDefs, 'shift');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_shift: shift,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const shift = getParam(options, paramDefs, 'shift');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);
    const triW = cellScale;
    const triH = fr(triW * fr(0.8660254)); // sqrt(3)/2

    const litIdx = Math.min(fgIndex + 1, PALETTE_SIZE - 1);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const shiftOffset = fr(shift * cellScale);
    const recenter = fr(baseCellScale / cellScale);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // Center-anchor y
      const wpy = fr(fr(y - cy) + fr(cy * recenter));
      const row = Math.floor(fr(wpy / triH));
      const localY = fr(wpy - fr(row * triH));

      for (let x = 0; x < width; x++) {
        // Center-anchor x, then apply shift
        const wpx = fr(fr(fr(x - cx) + fr(cx * recenter)) - shiftOffset);
        const col = Math.floor(fr(wpx / triW));
        const localX = fr(wpx - fr(col * triW));

        // Determine up/down triangle: local_y < (1 - local_x/triW) * triH
        const threshold = fr(fr(1.0 - fr(localX / triW)) * triH);
        const isUp = localY < threshold ? 1 : 0;
        const parity = (((col + row) % 2) + 2) % 2;
        const idx = ((parity ^ isUp) === 0) ? 0 : litIdx;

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
