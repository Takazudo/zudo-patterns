import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of plus-cross cells across the canvas at granularity 1.
  { type: 'slider', key: 'crossCount', label: 'Cross Count', min: 4, max: 16, step: 1, defaultValue: 8 },
  // Arm thickness as a fraction of the cell size.
  { type: 'slider', key: 'armThickness', label: 'Arm Thickness', min: 0.15, max: 0.5, step: 0.01, defaultValue: 0.3 },
  // Granularity scales the cross cell size (tiling).
  granularityParam({ label: 'Cross Size' }),
];

/**
 * Plus Cross Grid — a regular grid of bold plus (+) crosses, each centered in
 * its cell, the simplest cross-icon tiling.
 */
// scheme-mode: minimal-2 — one fg cross color over open bg
export const plusCrossGrid: PatternGenerator = {
  name: 'plus-cross-grid',
  displayName: 'Plus Cross Grid',
  description: 'A regular grid of bold plus crosses centered in each cell',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const crossCount = Math.round(getParam(options, paramDefs, 'crossCount'));
    const armThickness = getParam(options, paramDefs, 'armThickness');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);
    const color = fgColors[pick % fgColors.length];

    const cell = (Math.max(width, height) / crossCount) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const arm = cell * armThickness;
    const half = cell * 0.4;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    ctx.fillStyle = color;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell * 0.5;
        const cy = row * cell + oy + cell * 0.5;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        ctx.fillRect(cx - arm * 0.5, cy - half, arm, half * 2);
        ctx.fillRect(cx - half, cy - arm * 0.5, half * 2, arm);
      }
    }
  },
};
