import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of X-cross cells across the canvas at granularity 1.
  { type: 'slider', key: 'crossCount', label: 'Cross Count', min: 4, max: 18, step: 1, defaultValue: 9 },
  // Stroke width of the diagonal arms in px.
  { type: 'slider', key: 'strokeWidth', label: 'Stroke Width', min: 1, max: 8, step: 0.5, defaultValue: 3 },
  // Granularity scales the X cell size (tiling).
  granularityParam({ label: 'X Size' }),
];

/**
 * X Cross Weave — a grid of diagonal saltire (X) crosses whose arms reach the
 * cell corners, reading as a woven diagonal cross net.
 */
// scheme-mode: minimal-2 — one fg X color over open bg
export const xCrossWeave: PatternGenerator = {
  name: 'x-cross-weave',
  displayName: 'X Cross Weave',
  description: 'A grid of diagonal saltire X crosses forming a woven net',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const crossCount = Math.round(getParam(options, paramDefs, 'crossCount'));
    const strokeWidth = getParam(options, paramDefs, 'strokeWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);
    const color = fgColors[pick % fgColors.length];

    const cell = (Math.max(width, height) / crossCount) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const r = cell * 0.42;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    ctx.strokeStyle = color;
    ctx.lineWidth = strokeWidth;
    ctx.lineCap = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell * 0.5;
        const cy = row * cell + oy + cell * 0.5;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        ctx.beginPath();
        ctx.moveTo(cx - r, cy - r);
        ctx.lineTo(cx + r, cy + r);
        ctx.moveTo(cx + r, cy - r);
        ctx.lineTo(cx - r, cy + r);
        ctx.stroke();
      }
    }
  },
};
