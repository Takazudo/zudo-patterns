import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Spacing between hatch strokes across the short axis.
  { type: 'slider', key: 'density', label: 'Hatch Density', min: 8, max: 30, step: 1, defaultValue: 16 },
  // Stroke weight of each hatch line.
  { type: 'slider', key: 'weight', label: 'Stroke Weight', min: 1, max: 5, step: 0.5, defaultValue: 2 },
  // Offset of the second (paired) stroke in each double-hatch couplet.
  { type: 'slider', key: 'pairGap', label: 'Pair Gap', min: 0.1, max: 0.5, step: 0.05, defaultValue: 0.25 },
  granularityParam({ label: 'Hatch Scale' }),
];

/**
 * Crosshatch Double-Weave — a four-direction crosshatch (horizontal, vertical,
 * and both diagonals) where every hatch line is doubled into a tight paired
 * couplet, building the dense ink-shading texture of engraving double-hatch.
 */
// scheme-mode: semantic — bg field with translucent four-way double hatching from the fg pool
export const crosshatchDoubleWeave: PatternGenerator = {
  name: 'crosshatch-double-weave',
  displayName: 'Crosshatch Double-Weave',
  description: 'Four-direction crosshatch with each line doubled into tight paired couplets',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const density = getParam(options, paramDefs, 'density');
    const weight = getParam(options, paramDefs, 'weight');
    const pairGap = getParam(options, paramDefs, 'pairGap');
    const granularity = getParam(options, paramDefs, 'granularity');

    const spacing = (Math.min(width, height) / density) / granularity;
    const gap = spacing * pairGap;
    const color = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    ctx.lineWidth = weight;
    ctx.strokeStyle = withAlpha(color, 0.45);

    const diag = Math.hypot(width, height);
    const hCount = Math.ceil(height / spacing) + 4;
    const vCount = Math.ceil(width / spacing) + 4;
    const dCount = Math.ceil((diag * 2) / spacing) + 4;

    // Horizontal couplets.
    for (let i = -2; i < hCount; i++) {
      const y = i * spacing;
      drawPair(ctx, 0, y, width, y, gap, true);
    }
    // Vertical couplets.
    for (let i = -2; i < vCount; i++) {
      const x = i * spacing;
      drawPair(ctx, x, 0, x, height, gap, false);
    }
    // Diagonal couplets (down-right), offset along x.
    for (let i = -dCount; i < dCount; i++) {
      const x0 = i * spacing - diag;
      drawPair(ctx, x0, -diag, x0 + diag * 2, diag, gap, false);
    }
    // Anti-diagonal couplets (up-right), offset along x.
    for (let i = -dCount; i < dCount; i++) {
      const x0 = i * spacing - diag;
      drawPair(ctx, x0, diag, x0 + diag * 2, -diag, gap, false);
    }
  },
};

function drawPair(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  gap: number,
  horizontal: boolean,
): void {
  const ox = horizontal ? 0 : gap;
  const oy = horizontal ? gap : 0;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.moveTo(x0 + ox, y0 + oy);
  ctx.lineTo(x1 + ox, y1 + oy);
  ctx.stroke();
}
