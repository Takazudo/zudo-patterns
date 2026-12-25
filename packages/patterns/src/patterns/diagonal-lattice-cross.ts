import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'divisions',
    label: 'Divisions',
    min: 6,
    max: 32,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.5,
    max: 4,
    step: 0.25,
    defaultValue: 1,
    advanced: true,
  },
];

/**
 * Diagonal lattice cross — two families of 45° diagonal lines crossing to form a
 * diamond lattice. Lines are drawn unconditionally across the full extended field.
 */
// scheme-mode: semantic
export const diagonalLatticeCross: PatternGenerator = {
  name: 'diagonal-lattice-cross',
  displayName: 'Diagonal Lattice Cross',
  description: 'Crossing 45-degree diagonal rules forming a diamond lattice',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const divisions = Math.round(getParam(options, paramDefs, 'divisions'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    const cell = Math.max(width, height) / (divisions * granularity);

    // Unconditional seed picks for the two diagonal families.
    const pickA = Math.floor(rand() * fgColors.length);
    const pickB = Math.floor(rand() * fgColors.length);
    const colorA = fgColors[pickA % fgColors.length];
    const colorB = fgColors[pickB % fgColors.length] ?? colorA;

    const diag = width + height;
    const steps = Math.ceil(diag / cell) + 4;

    ctx.setLineDash([]);
    ctx.lineWidth = lineWidth;

    // Family 1: lines of slope +1 (y = x + k).
    ctx.strokeStyle = colorA;
    for (let i = -2; i < steps; i++) {
      const k = i * cell - height;
      ctx.beginPath();
      ctx.moveTo(0, k);
      ctx.lineTo(width, k + width);
      ctx.stroke();
    }

    // Family 2: lines of slope -1 (y = -x + k).
    ctx.strokeStyle = colorB;
    for (let i = -2; i < steps; i++) {
      const k = i * cell;
      ctx.beginPath();
      ctx.moveTo(0, k);
      ctx.lineTo(width, k - width);
      ctx.stroke();
    }
  },
};
