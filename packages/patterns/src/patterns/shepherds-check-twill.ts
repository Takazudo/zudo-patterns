import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Check Divisions',
    min: 5,
    max: 22,
    step: 1,
    defaultValue: 12,
  },
  {
    // Twill bias offset: diagonal shift of the small two-color check (per cell).
    key: 'twillBias',
    label: 'Twill Bias',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  granularityParam(),
];

/**
 * Shepherd's check twill — small even two-color check with a diagonal twill
 * weave running through it. Translucent warp/weft bands plus a diagonal twill
 * overlay give the characteristic dogtooth-adjacent shepherd's check.
 */
// scheme-mode: semantic — two-color check + diagonal twill overlay
export const shepherdsCheckTwill: PatternGenerator = {
  name: 'shepherds-check-twill',
  displayName: "Shepherd's Check Twill",
  description: 'Small two-color check with a diagonal twill weave overlay',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const twillBias = getParam(options, paramDefs, 'twillBias');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / gridDivisions) / granularity;
    const colorA = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const colorB = fgColors[(Math.floor(rand() * fgColors.length) + 1) % fgColors.length];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Base check: even cells colorA, odd cells colorB.
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell;
        const y = row * cell;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;
        const dark = (((col + row) % 2) + 2) % 2 === 0;
        ctx.fillStyle = withAlpha(dark ? colorA : colorB, 0.5);
        ctx.fillRect(x, y, cell, cell);
      }
    }
    // Diagonal twill overlay: thin slashes biased across each cell.
    const twill = withAlpha(colorA, 0.35);
    ctx.strokeStyle = twill;
    ctx.lineWidth = Math.max(1, cell * 0.18);
    const shift = cell * twillBias;
    ctx.beginPath();
    for (let d = -rows; d < cols + rows; d++) {
      const x0 = d * cell + shift;
      ctx.moveTo(x0, -2 * cell);
      ctx.lineTo(x0 + (rows + 4) * cell, (rows + 4) * cell - 2 * cell);
    }
    ctx.stroke();
  },
};
