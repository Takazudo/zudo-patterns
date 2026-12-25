import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'rows',
    label: 'Rows',
    min: 5,
    max: 28,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'brickRatio',
    label: 'Brick Width Ratio',
    min: 1,
    max: 4,
    step: 0.25,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'offset',
    label: 'Row Offset',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Mortar Width',
    min: 0.5,
    max: 4,
    step: 0.25,
    defaultValue: 1.25,
    advanced: true,
  },
];

/**
 * Brick offset grid — a running-bond brick grid drawn as outlined cells: continuous
 * horizontal course lines with vertical joints shifted by a per-row offset.
 * Course and joint lines drawn unconditionally.
 */
// scheme-mode: semantic
export const brickOffsetGrid: PatternGenerator = {
  name: 'brick-offset-grid',
  displayName: 'Brick Offset Grid',
  description: 'Running-bond brick grid with per-row offset vertical joints',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rowsParam = Math.round(getParam(options, paramDefs, 'rows'));
    const brickRatio = getParam(options, paramDefs, 'brickRatio');
    const offset = getParam(options, paramDefs, 'offset');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    const rowH = Math.max(width, height) / (rowsParam * granularity);
    const brickW = rowH * brickRatio;
    const { oy } = centeredGridOrigin(width, height, rowH);

    // Unconditional seed pick for course vs joint color.
    const pick = Math.floor(rand() * fgColors.length);
    const courseColor = fgColors[pick % fgColors.length];
    const jointColor = fgColors[(pick + 1) % fgColors.length] ?? courseColor;

    const rows = Math.ceil(height / rowH) + 4;
    const cols = Math.ceil(width / brickW) + 4;

    ctx.setLineDash([]);
    ctx.lineWidth = lineWidth;

    // Continuous horizontal course lines.
    ctx.strokeStyle = courseColor;
    for (let r = -2; r < rows; r++) {
      const y = r * rowH + oy;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    // Per-row offset vertical joints.
    ctx.strokeStyle = jointColor;
    for (let r = -2; r < rows; r++) {
      const y0 = r * rowH + oy;
      const y1 = y0 + rowH;
      const shift = ((r % 2 === 0 ? 0 : offset) * brickW);
      for (let c = -2; c < cols; c++) {
        const x = c * brickW + shift;
        if (x < -brickW || x > width + brickW) continue;
        ctx.beginPath();
        ctx.moveTo(x, y0);
        ctx.lineTo(x, y1);
        ctx.stroke();
      }
    }
  },
};
