import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of scale rows across the canvas height at granularity 1.
  { type: 'slider', key: 'rowCount', label: 'Row Count', min: 4, max: 16, step: 1, defaultValue: 8 },
  // How far each row overlaps the one below (fraction of cell height).
  { type: 'slider', key: 'overlap', label: 'Overlap', min: 0, max: 0.6, step: 0.02, defaultValue: 0.3 },
  // Granularity scales the scale size (tiling).
  granularityParam({ label: 'Scale Size' }),
];

/**
 * Scallop Fish-Scale Rows — overlapping half-disc fish scales in offset rows,
 * the classic seigaiha-style imbrication used as a scaly waves motif.
 */
// scheme-mode: semantic — bg + alternating fg scale colors
export const scallopFishScaleRows: PatternGenerator = {
  name: 'scallop-fish-scale-rows',
  displayName: 'Scallop Fish-Scale Rows',
  description: 'Overlapping half-disc fish scales in offset rows',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rowCount = Math.round(getParam(options, paramDefs, 'rowCount'));
    const overlap = getParam(options, paramDefs, 'overlap');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Seeded color rotation (consume rand() unconditionally).
    const pick = Math.floor(rand() * fgColors.length);

    const cell = (height / rowCount) * granularity;
    const radius = cell;
    const stepY = cell * (1 - overlap);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / stepY) + 4;

    // Draw back-to-front (top rows first) so lower scales overlap upper ones.
    for (let row = -2; row < rows; row++) {
      const y = row * stepY + oy;
      const stagger = (row & 1) === 0 ? 0 : cell * 0.5;
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + stagger;
        if (cx < -radius || cx > width + radius || y < -radius || y > height + radius) continue;
        const ci = (row + col + pick) % fgColors.length;
        ctx.fillStyle = fgColors[((ci % fgColors.length) + fgColors.length) % fgColors.length];
        ctx.beginPath();
        ctx.arc(cx, y, radius, Math.PI, 2 * Math.PI);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
