import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'stitchCols',
    label: 'Stitch Columns',
    min: 8,
    max: 48,
    step: 1,
    defaultValue: 22,
  },
  {
    // Aspect of a single knit stitch (V-shape) — height vs width of one cell.
    type: 'slider',
    key: 'stitchAspect',
    label: 'Stitch Aspect',
    min: 0.6,
    max: 1.6,
    step: 0.05,
    defaultValue: 0.9,
  },
  {
    // Thickness of the V leg as a fraction of cell width.
    type: 'slider',
    key: 'legWidth',
    label: 'Leg Width',
    min: 0.1,
    max: 0.45,
    step: 0.02,
    defaultValue: 0.26,
  },
  granularityParam(),
];

/**
 * Stockinette knit — the smooth jersey face of plain knitting: a field of
 * nested "V" stitches in offset rows. Each cell draws a small chevron V (the two
 * legs of one knit stitch); alternate rows half-offset to interlock like real
 * stockinette columns.
 */
// scheme-mode: semantic — bg + V-stitch knit field from fg pool
export const stockinetteStitchField: PatternGenerator = {
  name: 'stockinette-stitch-field',
  displayName: 'Stockinette Stitch Field',
  description: 'Smooth jersey field of nested knit V-stitches in offset rows',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const stitchCols = Math.max(2, Math.round(getParam(options, paramDefs, 'stitchCols')));
    const stitchAspect = getParam(options, paramDefs, 'stitchAspect');
    const legWidth = getParam(options, paramDefs, 'legWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cellW = (width / stitchCols) / granularity;
    const cellH = cellW * stitchAspect;
    const leg = cellW * legWidth;

    const stitchColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const shadeColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const cols = Math.ceil(width / cellW) + 4;
    const rows = Math.ceil(height / cellH) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cellW);

    for (let row = -2; row < rows; row++) {
      const rowOffset = row % 2 === 0 ? 0 : cellW / 2;
      for (let col = -2; col < cols; col++) {
        const x = col * cellW + ox + rowOffset;
        const y = row * cellH + oy;
        if (x < -cellW || x > width + cellW || y < -cellH || y > height + cellH) continue;

        // Draw the knit V: two thick legs meeting at the bottom center.
        ctx.fillStyle = stitchColor;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + leg, y);
        ctx.lineTo(x + cellW / 2, y + cellH - leg);
        ctx.lineTo(x + cellW - leg, y);
        ctx.lineTo(x + cellW, y);
        ctx.lineTo(x + cellW / 2 + leg / 2, y + cellH);
        ctx.lineTo(x + cellW / 2 - leg / 2, y + cellH);
        ctx.closePath();
        ctx.fill();

        // A faint recess dot at the stitch base for jersey depth.
        ctx.globalAlpha = 0.18;
        ctx.fillStyle = shadeColor;
        ctx.fillRect(x + cellW / 2 - leg / 4, y + cellH - leg, leg / 2, leg);
        ctx.globalAlpha = 1;
      }
    }
  },
};
