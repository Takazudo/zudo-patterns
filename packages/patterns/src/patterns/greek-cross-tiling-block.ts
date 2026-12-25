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
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'gap',
    label: 'Cross Gap',
    min: 0,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.12,
  },
  granularityParam(),
];

/**
 * Greek-cross tiling — equal-armed crosses laid edge-to-edge on a square grid.
 * Each cross is built from a 3×3 sub-grid (center + four arms filled),
 * producing a dense interlocking field. Gap shrinks each cross within its cell.
 */
// scheme-mode: semantic — bg + cross fills from fg pool
export const greekCrossTilingBlock: PatternGenerator = {
  name: 'greek-cross-tiling-block',
  displayName: 'Greek Cross Tiling Block',
  description: 'Equal-armed Greek crosses tiled edge-to-edge across the canvas',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const gap = getParam(options, paramDefs, 'gap');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // 3-unit Greek cross: arm width = cell/3, inset by gap
    const unit = cell / 3;
    const inset = cell * gap;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x0 = col * cell + ox;
        const y0 = row * cell + oy;

        const colorIndex = Math.floor(rand() * fgColors.length);
        if (x0 < -cell || x0 > width + cell || y0 < -cell || y0 > height + cell) continue;

        ctx.fillStyle = fgColors[colorIndex % fgColors.length];
        // vertical bar (full height, middle column)
        ctx.fillRect(x0 + unit, y0 + inset, unit, cell - inset * 2);
        // horizontal bar (full width, middle row)
        ctx.fillRect(x0 + inset, y0 + unit, cell - inset * 2, unit);
      }
    }
  },
};
