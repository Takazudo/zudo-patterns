import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 5,
    max: 22,
    step: 1,
    defaultValue: 11,
  },
  {
    type: 'slider',
    key: 'inset',
    label: 'Window Inset',
    min: 0.1,
    max: 0.35,
    step: 0.01,
    defaultValue: 0.22,
  },
  granularityParam(),
];

/**
 * Lattice cell window grid — each lattice cell holds a square "window": an
 * outer frame plus an inset solid pane, so the field reads as a grid of cells
 * cut open like windows. Frame and pane take separate fg colors per cell.
 */
// scheme-mode: semantic — bg + per-cell frame/pane from fg pool
export const latticeCellWindowGrid: PatternGenerator = {
  name: 'lattice-cell-window-grid',
  displayName: 'Lattice Cell Window Grid',
  description: 'Grid of cells each holding a framed window with an inset solid pane',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const inset = getParam(options, paramDefs, 'inset');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const lw = Math.max(1, cell * 0.07);
    ctx.lineWidth = lw;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        const frameIndex = Math.floor(rand() * fgColors.length);
        const paneIndex = Math.floor(rand() * fgColors.length);

        const pad = cell * 0.12;
        const fx = x + pad;
        const fy = y + pad;
        const fs = cell - pad * 2;

        // Solid inset pane.
        const pane = cell * inset;
        ctx.fillStyle = fgColors[paneIndex % fgColors.length];
        ctx.fillRect(x + (cell - pane) / 2, y + (cell - pane) / 2, pane, pane);

        // Outer window frame.
        ctx.strokeStyle = fgColors[frameIndex % fgColors.length];
        ctx.strokeRect(fx + lw / 2, fy + lw / 2, fs - lw, fs - lw);
      }
    }
  },
};
