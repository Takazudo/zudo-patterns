import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'columns',
    label: 'Columns',
    min: 8,
    max: 48,
    step: 1,
    defaultValue: 24,
  },
  {
    type: 'slider',
    key: 'rows',
    label: 'Rows',
    min: 8,
    max: 48,
    step: 1,
    defaultValue: 24,
  },
  {
    type: 'slider',
    key: 'bulgeStrength',
    label: 'Bulge Strength',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
  },
  granularityParam(),
];

/**
 * Op-art warp grid — a Bridget-Riley-style black-and-white checker grid pushed
 * through a lens warp: square cells swell near a focal point and compress toward
 * the edges, producing a bulging optical illusion. Two alternating fg colors.
 */
// scheme-mode: minimal-2 — bg + two alternating checker colors from fg pool
export const opartWarpGrid: PatternGenerator = {
  name: 'opart-warp-grid',
  displayName: 'Op-Art Warp Grid',
  description: 'Bridget-Riley checker grid warped through an optical lens bulge',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const columns = getParam(options, paramDefs, 'columns');
    const rowsParam = getParam(options, paramDefs, 'rows');
    const bulgeStrength = getParam(options, paramDefs, 'bulgeStrength');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cols = Math.max(4, Math.round(columns * granularity));
    const rows = Math.max(4, Math.round(rowsParam * granularity));

    const offset = Math.floor(rand() * fgColors.length);
    const colorA = fgColors[offset % fgColors.length];
    const colorB = fgColors[(offset + 1) % fgColors.length];

    // Focal point of the warp (seed-driven, near center).
    const fx = 0.5 + (rand() - 0.5) * 0.4;
    const fy = 0.5 + (rand() - 0.5) * 0.4;

    // A warp function that bunches grid lines near the focal point.
    const warp = (u: number, f: number): number => {
      const d = u - f;
      return f + d - bulgeStrength * d * (1 - Math.abs(d)) * Math.sign(d);
    };

    // Precompute warped line positions on each axis.
    const xLines: number[] = [];
    for (let i = 0; i <= cols; i++) {
      xLines.push(warp(i / cols, fx) * width);
    }
    const yLines: number[] = [];
    for (let j = 0; j <= rows; j++) {
      yLines.push(warp(j / rows, fy) * height);
    }

    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const x0 = xLines[i];
        const x1 = xLines[i + 1];
        const y0 = yLines[j];
        const y1 = yLines[j + 1];
        ctx.fillStyle = ((i + j) & 1) ? colorA : colorB;
        ctx.fillRect(x0, y0, x1 - x0 + 0.5, y1 - y0 + 0.5);
      }
    }
  },
};
