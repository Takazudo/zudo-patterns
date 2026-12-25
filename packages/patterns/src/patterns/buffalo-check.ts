import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, darken } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 8,
    max: 120,
    step: 2,
    defaultValue: 48,
  },
  {
    key: 'borderWidth',
    label: 'Border Width',
    type: 'slider',
    min: 0,
    max: 0.15,
    step: 0.01,
    defaultValue: 0.06,
  },
  {
    // Seed-picks which shuffled fg color becomes the check fill (rng-choice).
    key: 'fgColorIndex',
    label: 'Check Color',
    type: 'select',
    options: [
      { value: 0, label: '1' },
      { value: 1, label: '2' },
      { value: 2, label: '3' },
      { value: 3, label: '4' },
      { value: 4, label: '5' },
      { value: 5, label: '6' },
      { value: 6, label: '7' },
    ],
    defaultValue: 0,
    advanced: true,
  },
  {
    // Hardcoded darken(fg, 0.5) for border; default preserves today's look.
    key: 'borderDarken',
    label: 'Border Darkness',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
];

/**
 * Buffalo check — large bold 2-color check pattern with thin dark borders.
 * Oversized squares in strongly contrasting colors with a dark edge accent,
 * typical of the classic lumberjack / Buffalo plaid look.
 */
// scheme-mode: minimal-2
export const buffaloCheck: PatternGenerator = {
  name: 'buffalo-check',
  displayName: 'Buffalo Check',
  description: 'Large bold 2-color check with dark border accent — classic lumberjack plaid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const cellSize = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const borderFraction = getParam(options, paramDefs, 'borderWidth');
    const borderW = cellSize * borderFraction;
    const fgColorIndex = Math.round(getParam(options, paramDefs, 'fgColorIndex'));
    const fg = fgColors[fgColorIndex % fgColors.length];
    const borderDarken = getParam(options, paramDefs, 'borderDarken');
    const borderColor = darken(fg, borderDarken);

    // Anchor the grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);

    const cols = Math.ceil(width / cellSize) + 3;
    const rows = Math.ceil(height / cellSize) + 3;

    // Fill alternating squares
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cellSize + ox;
        const y = row * cellSize + oy;
        if ((row + col) % 2 === 0) {
          ctx.fillStyle = fg;
          ctx.fillRect(x, y, cellSize, cellSize);
        }
        // Draw borders on all cells for the grid separation
        if (borderW > 0) {
          ctx.fillStyle = borderColor;
          ctx.fillRect(x, y, cellSize, borderW);
          ctx.fillRect(x, y, borderW, cellSize);
        }
      }
    }
  },
};
