import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'threadCount',
    label: 'Thread Count',
    min: 8,
    max: 48,
    step: 1,
    defaultValue: 24,
  },
  {
    // Satin repeat size (5-end, 8-end satin, etc.) and step move.
    type: 'slider',
    key: 'repeatSize',
    label: 'Satin Repeat',
    min: 4,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'tieSize',
    label: 'Tie Size',
    min: 0.3,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.6,
  },
  granularityParam(),
];

/**
 * Satin weave — long weft floats with widely scattered, non-adjacent binding
 * points (the satin "tie-downs"). The sparse interruptions give satin its
 * smooth, lustrous face. Floats are the field color; ties are small dots.
 */
// scheme-mode: semantic — bg + satin float field with scattered ties from fg pool
export const satinFloatWeave: PatternGenerator = {
  name: 'satin-float-weave',
  displayName: 'Satin Float Weave',
  description: 'Long satin floats with scattered non-adjacent tie-down points',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const threadCount = Math.max(2, Math.round(getParam(options, paramDefs, 'threadCount')));
    const repeatSize = Math.max(4, Math.round(getParam(options, paramDefs, 'repeatSize')));
    const tieSize = getParam(options, paramDefs, 'tieSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / threadCount / granularity;

    const floatColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const tieColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    // Satin move number: a step coprime-ish to repeatSize so ties never adjoin.
    const move = repeatSize % 2 === 0 ? 3 : 2;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        ctx.fillStyle = floatColor;
        ctx.fillRect(x, y, cell, cell);

        // The single tie-down in this column for this repeat row band.
        const rr = ((row % repeatSize) + repeatSize) % repeatSize;
        const tieCol = (rr * move) % repeatSize;
        const cc = ((col % repeatSize) + repeatSize) % repeatSize;
        if (cc === tieCol) {
          const d = cell * tieSize;
          ctx.fillStyle = tieColor;
          ctx.fillRect(x + (cell - d) / 2, y + (cell - d) / 2, d, d);
        }
      }
    }
  },
};
