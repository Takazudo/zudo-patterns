import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of large windowpane cells across the canvas at granularity 1.
  { type: 'slider', key: 'paneCount', label: 'Pane Count', min: 3, max: 12, step: 1, defaultValue: 6 },
  // Thickness of the windowpane lines in px.
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 1, max: 8, step: 0.5, defaultValue: 3 },
  // Granularity scales the pane size (tiling).
  granularityParam({ label: 'Pane Size' }),
];

/**
 * Windowpane Plaid Grid — widely-spaced single-color lines forming large open
 * window-like cells, the minimal windowpane check used on suiting cloth.
 */
// scheme-mode: minimal-2 — one fg line color over open bg
export const windowpanePlaidGrid: PatternGenerator = {
  name: 'windowpane-plaid-grid',
  displayName: 'Windowpane Plaid Grid',
  description: 'Widely-spaced single-color lines forming large open windowpane cells',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const paneCount = Math.round(getParam(options, paramDefs, 'paneCount'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Seeded line color (consume rand() unconditionally).
    const pick = Math.floor(rand() * fgColors.length);
    const color = fgColors[pick % fgColors.length];

    const cell = (Math.max(width, height) / paneCount) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;

    for (let col = -2; col < cols; col++) {
      const x = col * cell + ox;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let row = -2; row < rows; row++) {
      const y = row * cell + oy;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
  },
};
