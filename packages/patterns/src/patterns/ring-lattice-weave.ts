import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 20,
    max: 90,
    step: 2,
    defaultValue: 40,
  },
  {
    type: 'slider',
    key: 'ringThickness',
    label: 'Ring Thickness',
    min: 0.06,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.16,
  },
  granularityParam(),
];

/**
 * Ring lattice weave — interlocking ring outlines arranged on a half-offset grid
 * so adjacent rings link like chain mail. Rings on alternating rows are nudged so
 * they interlace, forming a woven lattice of annuli.
 */
// scheme-mode: semantic — bg + lattice ring colors from fg pool
export const ringLatticeWeave: PatternGenerator = {
  name: 'ring-lattice-weave',
  displayName: 'Ring Lattice Weave',
  description: 'Interlocking rings on an offset grid woven into a chain-mail lattice',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize') / granularity;
    const ringThickness = getParam(options, paramDefs, 'ringThickness');

    const radius = cellSize * 0.62;
    ctx.lineWidth = Math.max(1, cellSize * ringThickness);

    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;

    for (let row = -2; row < rows; row++) {
      const rowOffset = (row & 1) * (cellSize / 2);
      for (let col = -2; col < cols; col++) {
        const cx = col * cellSize + rowOffset;
        const cy = row * cellSize;

        const colorPick = Math.floor(rand() * fgColors.length);

        if (cx < -cellSize || cx > width + cellSize || cy < -cellSize || cy > height + cellSize) {
          continue;
        }

        ctx.strokeStyle = fgColors[colorPick % fgColors.length];
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  },
};
