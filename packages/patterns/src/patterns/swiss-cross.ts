import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'armRatio',
    label: 'Arm Width Ratio',
    type: 'slider',
    min: 0.2,
    max: 0.55,
    step: 0.05,
    defaultValue: 0.35,
  },
  {
    // Cross arm length as a fraction of cell size — controls how much space the cross occupies.
    key: 'armLength',
    label: 'Arm Length',
    type: 'slider',
    min: 0.5,
    max: 1.0,
    step: 0.05,
    defaultValue: 0.8,
    advanced: true,
  },
  colorOffsetParam(),
];

/**
 * Swiss-cross — bold filled plus shapes on a solid background, in a regular grid.
 * Inspired by the Swiss flag cross: wide rectangular arms forming a thick plus.
 */
// scheme-mode: semantic
export const swissCross: PatternGenerator = {
  name: 'swiss-cross',
  displayName: 'Swiss Cross',
  description: 'Bold filled plus signs on solid background, inspired by the Swiss flag',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const g = getParam(options, paramDefs, 'granularity');
    const armRatio = getParam(options, paramDefs, 'armRatio');
    const armLengthFrac = getParam(options, paramDefs, 'armLength');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    // ~8 tiles across at g=1 — bigger motif for Swiss cross, coarser as g rises
    const cell = (Math.max(width, height) / 8) * g;
    const armW = cell * armRatio;
    const armL = cell * armLengthFrac;

    // Anchor the grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        ctx.fillStyle = fgColors[wrapIndex(row * cols + col + colorOffset, fgColors.length)];

        // Horizontal bar
        ctx.fillRect(cx - armL / 2, cy - armW / 2, armL, armW);
        // Vertical bar
        ctx.fillRect(cx - armW / 2, cy - armL / 2, armW, armL);
      }
    }
  },
};
