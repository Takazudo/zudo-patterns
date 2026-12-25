import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of discs across the canvas at granularity 1.
  { type: 'slider', key: 'cellCount', label: 'Disc Count', min: 4, max: 18, step: 1, defaultValue: 10 },
  // Disc radius relative to the cell (1 = touching).
  { type: 'slider', key: 'fillRatio', label: 'Pack Tightness', min: 0.7, max: 1, step: 0.01, defaultValue: 0.94 },
  // Granularity scales the disc size (tiling).
  granularityParam({ label: 'Disc Size' }),
];

/**
 * Circle Packing Rows — densely packed touching discs on hex-offset rows, a
 * tight bubble-packing fill.
 */
// scheme-mode: semantic — bg + fgColors cycle per disc
export const circlePackingRows: PatternGenerator = {
  name: 'circle-packing-rows',
  displayName: 'Circle Packing Rows',
  description: 'Densely packed touching discs on hex-offset rows',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellCount = Math.round(getParam(options, paramDefs, 'cellCount'));
    const fillRatio = getParam(options, paramDefs, 'fillRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const offset = Math.floor(rand() * fgColors.length);

    const cell = (Math.max(width, height) / cellCount) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const radius = cell * 0.5 * fillRatio;
    for (let row = -2; row < rows; row++) {
      const shift = (((row % 2) + 2) % 2) * 0.5;
      for (let col = -2; col < cols; col++) {
        const cx = (col + shift) * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        ctx.fillStyle = fgColors[wrapIndex(offset + col + row, fgColors.length)];
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
