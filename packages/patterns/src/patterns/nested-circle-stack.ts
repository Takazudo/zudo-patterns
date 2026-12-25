import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of cells across the canvas at granularity 1.
  { type: 'slider', key: 'cellCount', label: 'Cell Count', min: 3, max: 12, step: 1, defaultValue: 6 },
  // Nested filled discs per cell.
  { type: 'slider', key: 'stackDepth', label: 'Stack Depth', min: 2, max: 6, step: 1, defaultValue: 4 },
  // Lateral offset of each nested disc relative to the cell, biasing the stack.
  { type: 'slider', key: 'skew', label: 'Stack Skew', min: 0, max: 0.3, step: 0.01, defaultValue: 0.12 },
  // Granularity scales the cell size (tiling).
  granularityParam({ label: 'Cell Size' }),
];

/**
 * Nested Circle Stack — each cell stacks progressively smaller filled discs
 * with a slight diagonal offset, like a tilted nested-bowl motif.
 */
// scheme-mode: semantic — bg + fgColors cycle per stacked disc
export const nestedCircleStack: PatternGenerator = {
  name: 'nested-circle-stack',
  displayName: 'Nested Circle Stack',
  description: 'Cells stacking progressively smaller offset filled discs',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellCount = Math.round(getParam(options, paramDefs, 'cellCount'));
    const stackDepth = Math.round(getParam(options, paramDefs, 'stackDepth'));
    const skew = getParam(options, paramDefs, 'skew');
    const granularity = getParam(options, paramDefs, 'granularity');

    const offset = Math.floor(rand() * fgColors.length);

    const cell = (Math.max(width, height) / cellCount) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const maxR = cell * 0.46;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const baseX = col * cell + ox + cell / 2;
        const baseY = row * cell + oy + cell / 2;
        if (baseX < -cell || baseX > width + cell || baseY < -cell || baseY > height + cell) continue;
        for (let s = 0; s < stackDepth; s++) {
          const t = s / stackDepth;
          const radius = maxR * (1 - t);
          const dx = t * skew * cell;
          const dy = t * skew * cell;
          ctx.fillStyle = fgColors[(offset + s) % fgColors.length];
          ctx.beginPath();
          ctx.arc(baseX + dx, baseY + dy, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
