import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellCount',
    label: 'Cell Count',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    // Number of recessed steps from the raised ridge down to the pit center.
    type: 'slider',
    key: 'steps',
    label: 'Recess Steps',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    // How much each inner step darkens toward the pit.
    type: 'slider',
    key: 'pitDepth',
    label: 'Pit Depth',
    min: 0.05,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.18,
  },
  granularityParam(),
];

/**
 * Waffle weave — the honeycomb dish-towel texture: a grid of square pits, each
 * pit drawn as concentric stepped squares that recess (darken) toward the center,
 * with raised ridges along the cell borders. Classic three-dimensional waffle.
 */
// scheme-mode: semantic — bg + stepped waffle pits from fg pool
export const waffleWeaveCells: PatternGenerator = {
  name: 'waffle-weave-cells',
  displayName: 'Waffle Weave Cells',
  description: 'Honeycomb waffle texture of concentric stepped recessed square pits',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellCount = Math.max(2, Math.round(getParam(options, paramDefs, 'cellCount')));
    const steps = Math.max(2, Math.round(getParam(options, paramDefs, 'steps')));
    const pitDepth = getParam(options, paramDefs, 'pitDepth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / cellCount / granularity;

    const ridgeColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const pitColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        // Raised ridge fills the whole cell.
        ctx.fillStyle = ridgeColor;
        ctx.fillRect(x, y, cell, cell);

        // Concentric stepped squares recessing toward the pit center.
        const stepSize = cell / 2 / steps;
        for (let s = 1; s <= steps; s++) {
          const inset = s * stepSize;
          const sz = cell - inset * 2;
          if (sz <= 0) break;
          ctx.globalAlpha = Math.min(1, pitDepth * s);
          ctx.fillStyle = pitColor;
          ctx.fillRect(x + inset, y + inset, sz, sz);
        }
        ctx.globalAlpha = 1;
      }
    }
  },
};
