import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'notchRatio',
    label: 'Chevron Notch',
    min: 0.1,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.3,
  },
  granularityParam(),
];

/**
 * Interlocking triangle chevrons — each cell holds an up-pointing chevron built
 * from a triangle with a triangular notch cut from its base, so adjacent rows
 * nest into one another like stacked arrowheads. Per-cell fg color.
 */
// scheme-mode: semantic — bg + filled chevron arrowheads from fg pool
export const interlockingTriangleChevrons: PatternGenerator = {
  name: 'interlocking-triangle-chevrons',
  displayName: 'Interlocking Triangle Chevrons',
  description: 'Grid of notched triangle chevrons nesting like stacked arrowheads',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const notchRatio = getParam(options, paramDefs, 'notchRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const half = cell * 0.48;
    const notch = cell * notchRatio;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const colorIndex = Math.floor(rand() * fgColors.length);
        ctx.fillStyle = fgColors[colorIndex % fgColors.length];

        const top = cy - half;
        const bottom = cy + half;
        // Apex up, base notched inward at the bottom middle → chevron.
        ctx.beginPath();
        ctx.moveTo(cx, top);
        ctx.lineTo(cx + half, bottom);
        ctx.lineTo(cx, bottom - notch);
        ctx.lineTo(cx - half, bottom);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
