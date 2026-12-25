import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Period (in rows) of the vertical shift wave that creates the twist.
  { type: 'slider', key: 'period', label: 'Twist Period', min: 3, max: 24, step: 1, defaultValue: 9 },
  // Max horizontal shift as a fraction of a cell.
  { type: 'slider', key: 'shift', label: 'Twist Amount', min: 0, max: 0.95, step: 0.05, defaultValue: 0.5 },
];

/**
 * Twisted columns — vertical columns of squares whose horizontal offset
 * shifts sinusoidally with row, so each column appears to twist like a
 * barber pole / braided ribbon.
 */
// scheme-mode: minimal-2
export const twistedColumns: PatternGenerator = {
  name: 'twisted-columns',
  displayName: 'Twisted Columns',
  description: 'Columns of squares with shifting horizontal offsets — twist illusion',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const period = getParam(options, paramDefs, 'period');
    const shift = getParam(options, paramDefs, 'shift');

    const cell = (Math.max(width, height) / 16) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const aIdx = Math.floor(rand() * fgColors.length);
    const bIdx = (aIdx + 1 + Math.floor(rand() * (fgColors.length - 1))) % fgColors.length;
    const colA = fgColors[aIdx];
    const colB = fgColors[bIdx];

    // Anchor grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let col = -2; col < cols; col++) {
      // Phase per column so the twist marches across the canvas.
      const phase = col * 0.6;
      for (let row = -2; row < rows; row++) {
        const off = Math.sin((row / period) * Math.PI * 2 + phase) * shift * cell;
        const x = col * cell + ox + off;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;
        ctx.fillStyle = (row + col) % 2 === 0 ? colA : colB;
        ctx.fillRect(x, y, cell - 1, cell - 1);
      }
    }
  },
};
