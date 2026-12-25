import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Weave Divisions',
    min: 8,
    max: 32,
    step: 1,
    defaultValue: 16,
  },
  {
    // Faint colored overcheck riding over the glen ground, Prince-of-Wales style.
    key: 'overEvery',
    label: 'Overcheck Spacing',
    type: 'slider',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

/**
 * Glen / Prince-of-Wales check — a glen plaid built from alternating dense and
 * sparse thread blocks (the woven "ground"), overlaid with a faint colored
 * overcheck grid. Grouped translucent warp/weft bands of two densities plus a
 * wide accent overcheck reproduce the Prince-of-Wales look.
 */
// scheme-mode: indexed — glen ground threads + accent overcheck
export const glenPrinceCheck: PatternGenerator = {
  name: 'glen-prince-check',
  displayName: 'Glen Prince Check',
  description: 'Glen plaid ground with a faint Prince-of-Wales overcheck grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const overEvery = Math.max(4, Math.round(getParam(options, paramDefs, 'overEvery')));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / gridDivisions) / granularity;
    const threadColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const overColor = fgColors[(Math.floor(rand() * fgColors.length) + 3) % fgColors.length];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Glen ground: 4-cell blocks alternate dense (solid band) and sparse
    // (a fine thread), so a 2x2 super-cell weaves the glen hatch.
    const blockOf = (i: number) => Math.floor(((i % 4) + 4) % 4 / 2); // 0,0,1,1 → dense/sparse
    const thinW = Math.max(1, cell * 0.18);

    ctx.fillStyle = withAlpha(threadColor, 0.5);
    for (let col = -2; col < cols; col++) {
      const dense = blockOf(col) === 0;
      const w = dense ? cell : thinW;
      const x = dense ? col * cell : col * cell + (cell - thinW) / 2;
      ctx.fillRect(x, -2 * cell, w, (rows + 4) * cell);
    }
    for (let row = -2; row < rows; row++) {
      const dense = blockOf(row) === 0;
      const h = dense ? cell : thinW;
      const y = dense ? row * cell : row * cell + (cell - thinW) / 2;
      ctx.fillRect(-2 * cell, y, (cols + 4) * cell, h);
    }

    // Prince-of-Wales overcheck: faint wide accent lines over the ground.
    const over = withAlpha(overColor, 0.4);
    const boldW = Math.max(2, cell * 0.4);
    ctx.fillStyle = over;
    for (let col = -2; col < cols; col++) {
      if (((col % overEvery) + overEvery) % overEvery !== 0) continue;
      ctx.fillRect(col * cell - boldW / 2, -2 * cell, boldW, (rows + 4) * cell);
    }
    for (let row = -2; row < rows; row++) {
      if (((row % overEvery) + overEvery) % overEvery !== 0) continue;
      ctx.fillRect(-2 * cell, row * cell - boldW / 2, (cols + 4) * cell, boldW);
    }
  },
};
