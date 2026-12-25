import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of grid cells across the canvas at granularity 1.
  { type: 'slider', key: 'cellCount', label: 'Cell Count', min: 6, max: 24, step: 1, defaultValue: 12 },
  // Thickness of the thin tattersall lines in px.
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 1, max: 5, step: 0.5, defaultValue: 2 },
  // Granularity scales the cell size (tiling).
  granularityParam({ label: 'Cell Size' }),
];

/**
 * Tattersall Thin-Line Grid — an even grid of thin lines in two alternating
 * colors over an open background, the spare regularly-spaced check used on
 * dress shirts and horse blankets.
 */
// scheme-mode: semantic — two line colors over open bg
export const tattersallThinLineGrid: PatternGenerator = {
  name: 'tattersall-thin-line-grid',
  displayName: 'Tattersall Thin-Line Grid',
  description: 'Spare two-color thin-line check grid over an open background, tattersall style',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellCount = Math.round(getParam(options, paramDefs, 'cellCount'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Two seeded line colors (consume rand() unconditionally).
    const rot = Math.floor(rand() * fgColors.length);
    const colA = fgColors[rot % fgColors.length];
    const colB = fgColors[(rot + 1) % fgColors.length];

    const cell = (Math.max(width, height) / cellCount) / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    ctx.lineWidth = lineWidth;

    for (let col = -2; col < cols; col++) {
      const x = col * cell + ox;
      ctx.strokeStyle = (((col % 2) + 2) % 2 === 0) ? colA : colB;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let row = -2; row < rows; row++) {
      const y = row * cell + oy;
      ctx.strokeStyle = (((row % 2) + 2) % 2 === 0) ? colA : colB;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
  },
};
