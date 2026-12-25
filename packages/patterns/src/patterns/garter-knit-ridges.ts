import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rowCount',
    label: 'Row Count',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 16,
  },
  {
    // Horizontal stitch bumps per ridge row.
    type: 'slider',
    key: 'stitchesPerRow',
    label: 'Stitches Per Row',
    min: 8,
    max: 48,
    step: 1,
    defaultValue: 22,
  },
  {
    type: 'slider',
    key: 'ridgeDepth',
    label: 'Ridge Depth',
    min: 0,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.3,
  },
  granularityParam(),
];

/**
 * Garter knit — horizontal ridges of bumpy purl rows (every row a ridge). Each
 * ridge row is a run of small horizontal dashes (the purl bumps); alternating
 * ridge rows recess slightly to give the corrugated garter texture.
 */
// scheme-mode: semantic — bg + horizontal garter ridges from fg pool
export const garterKnitRidges: PatternGenerator = {
  name: 'garter-knit-ridges',
  displayName: 'Garter Knit Ridges',
  description: 'Horizontal corrugated garter ridges of purl-bump stitches',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rowCount = Math.max(2, Math.round(getParam(options, paramDefs, 'rowCount')));
    const stitchesPerRow = Math.max(2, Math.round(getParam(options, paramDefs, 'stitchesPerRow')));
    const ridgeDepth = getParam(options, paramDefs, 'ridgeDepth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const rowH = (height / rowCount) / granularity;
    const stitchW = width / stitchesPerRow;

    const ridgeColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const valleyColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const rows = Math.ceil(height / rowH) + 4;
    const cols = Math.ceil(width / stitchW) + 4;
    const { oy } = centeredGridOrigin(width, height, rowH);

    for (let r = -2; r < rows; r++) {
      const y = r * rowH + oy;
      if (y < -rowH || y > height + rowH) continue;

      const raised = (r % 2 === 0);
      const base = raised ? ridgeColor : valleyColor;
      ctx.fillStyle = base;
      ctx.fillRect(0, y, width, rowH);

      // Purl-bump dashes: short horizontal pills offset every other row.
      const offset = raised ? 0 : stitchW / 2;
      ctx.fillStyle = raised ? valleyColor : ridgeColor;
      for (let c = -2; c < cols; c++) {
        const x = c * stitchW + offset;
        ctx.fillRect(x + stitchW * 0.15, y + rowH * 0.3, stitchW * 0.7, rowH * 0.4);
      }

      // Shade the valley rows for depth.
      if (!raised && ridgeDepth > 0) {
        ctx.globalAlpha = ridgeDepth;
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, y, width, rowH);
        ctx.globalAlpha = 1;
      }
    }
  },
};
