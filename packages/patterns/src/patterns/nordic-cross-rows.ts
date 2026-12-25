import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of Nordic-cross cells across the canvas at granularity 1.
  { type: 'slider', key: 'crossCount', label: 'Cross Count', min: 4, max: 14, step: 1, defaultValue: 7 },
  // Bar thickness as a fraction of the cell.
  { type: 'slider', key: 'barThickness', label: 'Bar Thickness', min: 0.12, max: 0.35, step: 0.01, defaultValue: 0.22 },
  // Granularity scales the cross cell size (tiling).
  granularityParam({ label: 'Cross Size' }),
];

/**
 * Nordic Cross Rows — rows of off-center Nordic (Scandinavian) crosses whose
 * vertical bar sits left of center, as on the Nordic flags.
 */
// scheme-mode: minimal-2 — one fg cross color over open bg
export const nordicCrossRows: PatternGenerator = {
  name: 'nordic-cross-rows',
  displayName: 'Nordic Cross Rows',
  description: 'Rows of off-center Nordic crosses with a left-shifted vertical bar',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const crossCount = Math.round(getParam(options, paramDefs, 'crossCount'));
    const barThickness = getParam(options, paramDefs, 'barThickness');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);
    const color = fgColors[pick % fgColors.length];

    const cell = (Math.max(width, height) / crossCount) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const bar = cell * barThickness;
    const ext = cell * 0.42;
    // Off-center vertical bar: shifted left of the cell center.
    const shift = cell * 0.12;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    ctx.fillStyle = color;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell * 0.5;
        const cy = row * cell + oy + cell * 0.5;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        const vx = cx - shift;
        ctx.fillRect(vx - bar * 0.5, cy - ext, bar, ext * 2);
        ctx.fillRect(cx - ext, cy - bar * 0.5, ext * 2, bar);
      }
    }
  },
};
