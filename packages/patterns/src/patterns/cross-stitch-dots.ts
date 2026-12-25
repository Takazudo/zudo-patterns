import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of cross-stitch cells across the canvas at granularity 1.
  { type: 'slider', key: 'stitchCount', label: 'Stitch Count', min: 8, max: 28, step: 1, defaultValue: 16 },
  // Stitch stroke width in px.
  { type: 'slider', key: 'strokeWidth', label: 'Stitch Width', min: 1, max: 6, step: 0.5, defaultValue: 2.5 },
  // Granularity scales the stitch cell size (tiling).
  granularityParam({ label: 'Stitch Size' }),
];

/**
 * Cross Stitch Dots — a fine grid of small X cross-stitches with a dot at every
 * grid intersection, the embroidery cross-stitch sampler look.
 */
// scheme-mode: minimal-2 — one fg thread color over open bg
export const crossStitchDots: PatternGenerator = {
  name: 'cross-stitch-dots',
  displayName: 'Cross Stitch Dots',
  description: 'A fine grid of small X cross-stitches with dots at the intersections',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const stitchCount = Math.round(getParam(options, paramDefs, 'stitchCount'));
    const strokeWidth = getParam(options, paramDefs, 'strokeWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);
    const color = fgColors[pick % fgColors.length];

    const cell = (Math.max(width, height) / stitchCount) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const r = cell * 0.3;
    const dot = Math.max(1, strokeWidth * 0.9);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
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
        // Dot at the grid intersection (cell corner).
        ctx.beginPath();
        ctx.arc(cx - cell * 0.5, cy - cell * 0.5, dot, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
