import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'flagSize',
    label: 'Flag Size (Granularity)',
    type: 'slider',
    min: 16,
    max: 100,
    step: 1,
    defaultValue: 48,
  },
  {
    key: 'rows',
    label: 'Rows',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 2,
  },
  {
    // Fraction of flagSize; controls how wide flags are relative to height
    key: 'flagAspect',
    label: 'Flag Aspect',
    type: 'slider',
    min: 0.4,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.8,
    advanced: true,
  },
  {
    // Gap between flags as fraction of flag width
    key: 'flagGap',
    label: 'Flag Gap',
    type: 'slider',
    min: 0,
    max: 0.5,
    step: 0.05,
    defaultValue: 0.15,
    advanced: true,
  },
  {
    // String vertical position within the row band, as fraction of rowSpacing
    key: 'stringOffset',
    label: 'String Offset',
    type: 'slider',
    min: 0,
    max: 0.5,
    step: 0.05,
    defaultValue: 0.15,
    advanced: true,
  },
];

/**
 * Hanging pennant-flag rows (bunting) — downward-pointing triangles in color
 * sequence hung from horizontal string lines, repeating across multiple rows.
 */
// scheme-mode: semantic
export const bunting: PatternGenerator = {
  name: 'bunting',
  displayName: 'Bunting',
  description: 'Hanging pennant triangles in rows — festive bunting decoration pattern',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const flagSize = getParam(options, paramDefs, 'flagSize');
    const numRows = Math.round(getParam(options, paramDefs, 'rows'));
    const flagAspect = getParam(options, paramDefs, 'flagAspect');
    const flagGapFraction = getParam(options, paramDefs, 'flagGap');
    const stringOffsetFraction = getParam(options, paramDefs, 'stringOffset');

    const flagH = flagSize;
    const flagW = flagSize * flagAspect;
    const rowSpacing = height / numRows;

    // gap between flags
    const gap = flagW * flagGapFraction;
    const flagPeriod = flagW + gap;

    // Anchor the flag column phase about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, flagPeriod);
    const cols = Math.ceil(width / flagPeriod) + 4;

    for (let row = 0; row < numRows; row++) {
      const stringY = row * rowSpacing + rowSpacing * stringOffsetFraction;

      // Draw the string line
      ctx.strokeStyle = fgColors[0];
      ctx.lineWidth = Math.max(1, flagSize * 0.03);
      ctx.beginPath();
      ctx.moveTo(-flagW, stringY);
      ctx.lineTo(width + flagW, stringY);
      ctx.stroke();

      for (let col = -2; col < cols; col++) {
        const x = col * flagPeriod + ox - (row % 2) * (flagPeriod / 2);

        const colorIdx = wrapIndex(row * cols + col, fgColors.length);
        const randColor = Math.floor(rand() * fgColors.length);
        ctx.fillStyle = fgColors[randColor];

        // Downward-pointing triangle (pennant)
        ctx.beginPath();
        ctx.moveTo(x, stringY);
        ctx.lineTo(x + flagW, stringY);
        ctx.lineTo(x + flagW / 2, stringY + flagH);
        ctx.closePath();
        ctx.fill();

        // Top border line of flag
        ctx.strokeStyle = bg;
        ctx.lineWidth = Math.max(1, flagSize * 0.02);
        ctx.beginPath();
        ctx.moveTo(x, stringY);
        ctx.lineTo(x + flagW, stringY);
        ctx.stroke();

        void colorIdx; // suppress unused warning
      }
    }
  },
};
