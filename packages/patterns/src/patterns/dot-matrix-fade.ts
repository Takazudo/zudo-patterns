import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size',
    type: 'slider',
    min: 8,
    max: 40,
    step: 1,
    defaultValue: 16,
  },
  {
    key: 'fadeAngle',
    label: 'Fade Direction',
    type: 'select',
    options: [
      { value: 0, label: 'Left to Right' },
      { value: 1, label: 'Top to Bottom' },
      { value: 2, label: 'Diagonal' },
    ],
    defaultValue: 0,
  },
  {
    key: 'minDotRatio',
    label: 'Min Dot Size',
    type: 'slider',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.1,
  },
  {
    key: 'maxDotRatio',
    label: 'Max Dot Size',
    type: 'slider',
    min: 0.1,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.5,
  },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Dot Matrix Fade — a regular grid of dots whose size fades smoothly
 * from large to small across the canvas in one chosen direction.
 */
// scheme-mode: semantic
export const dotMatrixFade: PatternGenerator = {
  name: 'dot-matrix-fade',
  displayName: 'Dot Matrix Fade',
  description: 'Grid of dots whose size fades across the canvas in one direction',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCell = getParam(options, paramDefs, 'cellSize');
    const fadeAngle = Math.floor(getParam(options, paramDefs, 'fadeAngle'));
    const minDotRatio = getParam(options, paramDefs, 'minDotRatio');
    const maxDotRatio = getParam(options, paramDefs, 'maxDotRatio');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));
    const cell = baseCell / granularity;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Center the dot lattice so granularity scales symmetrically from the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const dotColor = fgColors[colorOffset % fgColors.length];
    ctx.fillStyle = dotColor;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        let t: number;
        if (fadeAngle === 0) {
          t = cx / width;
        } else if (fadeAngle === 1) {
          t = cy / height;
        } else {
          t = (cx / width + cy / height) / 2;
        }
        t = Math.max(0, Math.min(1, t));

        const radius = (minDotRatio + t * (maxDotRatio - minDotRatio)) * cell;
        if (radius <= 0.1) continue;

        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
