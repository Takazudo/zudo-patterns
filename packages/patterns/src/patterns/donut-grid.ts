import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size',
    type: 'slider',
    min: 12,
    max: 60,
    step: 1,
    defaultValue: 28,
  },
  {
    key: 'ringThickness',
    label: 'Ring Thickness',
    type: 'slider',
    min: 0.05,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.18,
  },
  {
    key: 'outerRadiusRatio',
    label: 'Donut Size',
    type: 'slider',
    min: 0.2,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.38,
  },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Donut Grid — a regular grid of ring / donut shapes (stroked circles)
 * with hollow centers, showing the background through each hole.
 */
// scheme-mode: semantic
export const donutGrid: PatternGenerator = {
  name: 'donut-grid',
  displayName: 'Donut Grid',
  description: 'Evenly spaced rings march across the canvas, each a circle hollowed out at its center so the background shows through like a row of doughnuts',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCell = getParam(options, paramDefs, 'cellSize');
    const ringThickness = getParam(options, paramDefs, 'ringThickness');
    const outerRadiusRatio = getParam(options, paramDefs, 'outerRadiusRatio');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));
    const cell = baseCell / granularity;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Center the donut lattice so granularity scales symmetrically from the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const radius = cell * outerRadiusRatio;
    const lineWidth = Math.max(1, cell * ringThickness);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // Cycle colors by position; consume rand() unconditionally below.
        const jitter = rand();
        const colorIdx = (col + row + Math.floor(jitter * 2) + colorOffset) % fgColors.length;
        ctx.strokeStyle = fgColors[(colorIdx + fgColors.length) % fgColors.length];
        ctx.lineWidth = lineWidth;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  },
};
