import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rowCount',
    label: 'Row Count',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'startRatio',
    label: 'Start Dot Ratio',
    min: 0.1,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.2,
  },
  {
    type: 'slider',
    key: 'endRatio',
    label: 'End Dot Ratio',
    min: 0.4,
    max: 1,
    step: 0.02,
    defaultValue: 0.85,
  },
  {
    type: 'slider',
    key: 'rowStagger',
    label: 'Row Stagger',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Graduated Dot Ladder — a square grid of dots whose diameter grows step-wise
 * row by row from small at the top to large at the bottom, like a size chart.
 */
// scheme-mode: semantic — bg + ladder dots cycling fg pool
export const graduatedDotLadder: PatternGenerator = {
  name: 'graduated-dot-ladder',
  displayName: 'Graduated Dot Ladder',
  description: 'Grid of dots that grow step-wise larger row by row, top to bottom',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rowCountParam = getParam(options, paramDefs, 'rowCount');
    const startRatio = getParam(options, paramDefs, 'startRatio');
    const endRatio = getParam(options, paramDefs, 'endRatio');
    const rowStagger = getParam(options, paramDefs, 'rowStagger');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / rowCountParam / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Guaranteed central dot.
    ctx.fillStyle = fgColors[0];
    ctx.beginPath();
    ctx.arc(width / 2, height / 2, Math.max(1, (cell * (startRatio + endRatio) / 2) / 2), 0, Math.PI * 2);
    ctx.fill();

    for (let row = -2; row < rows; row++) {
      const stagger = (rand() - 0.5) * rowStagger * cell;
      // Graduated size: interpolate ratio by vertical position fraction.
      const yFrac = ((row * cell + oy) + cell / 2) / height;
      const ratio = startRatio + Math.min(1, Math.max(0, yFrac)) * (endRatio - startRatio);
      const r = (cell * ratio) / 2;

      for (let col = -2; col < cols; col++) {
        const colorPick = rand();
        const cx = col * cell + ox + cell / 2 + stagger;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        if (r < 0.4) continue;
        const idx = Math.floor(colorPick * fgColors.length) % fgColors.length;
        ctx.fillStyle = fgColors[idx];
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
