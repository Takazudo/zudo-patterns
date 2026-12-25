import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tileDivisions',
    label: 'Tile Divisions',
    min: 5,
    max: 22,
    step: 1,
    defaultValue: 11,
  },
  {
    // Per-tile chance the cut-pile rectangle is split into an interlocking L step.
    type: 'slider',
    key: 'stepChance',
    label: 'Interlock Density',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.55,
  },
  {
    // Depth of the embossed cut-pile shadow (Kuba raffia velvet has a tactile relief).
    type: 'slider',
    key: 'relief',
    label: 'Pile Relief',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.22,
  },
  granularityParam(),
];

/**
 * kuba-shoowa-velvet — Kuba Shoowa raffia cut-pile cloth: a field of square pile tiles
 * where many tiles are broken into interlocking L-shaped steps, each tile embossed with
 * a darker cut edge so the surface reads as tactile velvet relief.
 */
// scheme-mode: semantic — bg + all fgColors from palette
export const kubaShoowaVelvet: PatternGenerator = {
  name: 'kuba-shoowa-velvet',
  displayName: 'Kuba Shoowa Velvet',
  description: 'Raffia cut-pile tiles with interlocking L-steps and embossed pile relief',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = getParam(options, paramDefs, 'tileDivisions');
    const stepChance = getParam(options, paramDefs, 'stepChance');
    const relief = getParam(options, paramDefs, 'relief');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / divisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const reliefPx = cell * relief;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        const baseIdx = Math.floor(rand() * fgColors.length);
        const accentIdx = Math.floor(rand() * fgColors.length);
        const stepRoll = rand();
        const orient = Math.floor(rand() * 4);

        const base = fgColors[baseIdx % fgColors.length];
        ctx.fillStyle = base;
        ctx.fillRect(x, y, cell, cell);

        // Interlocking L-step: an accent quadrant carved into the tile corner.
        if (stepRoll < stepChance) {
          const half = cell / 2;
          const qx = orient % 2 === 0 ? x : x + half;
          const qy = orient < 2 ? y : y + half;
          ctx.fillStyle = fgColors[accentIdx % fgColors.length];
          ctx.fillRect(qx, qy, half, half);
        }

        // Embossed cut-pile edge: a darker inset border on bottom + right.
        if (reliefPx > 0) {
          ctx.fillStyle = darken(base, 0.6);
          ctx.fillRect(x, y + cell - reliefPx, cell, reliefPx);
          ctx.fillRect(x + cell - reliefPx, y, reliefPx, cell);
        }
      }
    }
  },
};
