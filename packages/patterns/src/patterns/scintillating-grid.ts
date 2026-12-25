import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 8,
    max: 60,
    step: 2,
    defaultValue: 24,
  },
  {
    type: 'slider',
    key: 'barWidth',
    label: 'Bar Width',
    min: 0.1,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.25,
  },
  {
    type: 'slider',
    key: 'dotRadius',
    label: 'Dot Radius',
    min: 0.05,
    max: 0.35,
    step: 0.01,
    defaultValue: 0.15,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

// scheme-mode: minimal-2
export const scintillatingGrid: PatternGenerator = {
  name: 'scintillating-grid',
  displayName: 'Scintillating Grid',
  description: 'A lattice of grey bars with pale discs at the crossings, where phantom dark dots flicker in the intersections you are not directly looking at.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = Math.max(8, getParam(options, paramDefs, 'cellSize') / granularity);
    const barWidth = getParam(options, paramDefs, 'barWidth') * cellSize;
    const dotRadius = getParam(options, paramDefs, 'dotRadius') * cellSize;

    const fg = fgColors[0];
    // Use a mid-tone for bars — split between bg and fg
    const barColor = fgColors[1] ?? fgColors[0];

    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;

    const { ox, oy } = centeredGridOrigin(width, height, cellSize);

    // Draw grid bars
    ctx.fillStyle = barColor;
    for (let c = -2; c < cols; c++) {
      const x = c * cellSize + ox;
      if (x < -cellSize || x > width + cellSize) continue;
      ctx.fillRect(x - barWidth * 0.5, -barWidth, barWidth, height + barWidth * 2);
    }
    for (let r = -2; r < rows; r++) {
      const y = r * cellSize + oy;
      if (y < -cellSize || y > height + cellSize) continue;
      ctx.fillRect(-barWidth, y - barWidth * 0.5, width + barWidth * 2, barWidth);
    }

    // Draw white discs at intersections
    ctx.fillStyle = bg;
    for (let c = -2; c < cols; c++) {
      for (let r = -2; r < rows; r++) {
        const x = c * cellSize + ox;
        const y = r * cellSize + oy;
        if (x < -cellSize || x > width + cellSize || y < -cellSize || y > height + cellSize) continue;
        ctx.beginPath();
        ctx.arc(x, y, dotRadius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
