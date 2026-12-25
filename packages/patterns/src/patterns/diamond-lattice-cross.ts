import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'divisions',
    label: 'Divisions',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'barWidth',
    label: 'Lattice Bar Width',
    min: 0.04,
    max: 0.35,
    step: 0.01,
    defaultValue: 0.14,
  },
  granularityParam(),
];

/**
 * Diamond lattice — crossing diagonal bars forming an open diamond
 * lattice, with a small diamond node at each intersection. Bars and
 * nodes draw from the foreground pool.
 */
// scheme-mode: semantic — bg + lattice bars + nodes from fg pool
export const diamondLatticeCross: PatternGenerator = {
  name: 'diamond-lattice-cross',
  displayName: 'Diamond Lattice Cross',
  description: 'Crossing diagonal bars forming an open diamond lattice with nodes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = Math.round(getParam(options, paramDefs, 'divisions'));
    const barWidth = getParam(options, paramDefs, 'barWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / divisions) / granularity;

    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Bar color — consume rand() unconditionally.
    const barIdx = Math.floor(rand() * fgColors.length);
    ctx.strokeStyle = fgColors[barIdx % fgColors.length];
    ctx.lineWidth = cell * barWidth;

    // Diagonal lines going down-right.
    for (let d = -rows - 2; d < cols + 2; d++) {
      ctx.beginPath();
      ctx.moveTo(d * cell + ox, oy - 2 * cell);
      ctx.lineTo(d * cell + (rows + 4) * cell + ox, (rows + 2) * cell + oy);
      ctx.stroke();
    }
    // Diagonal lines going down-left.
    for (let d = -2; d < cols + rows + 2; d++) {
      ctx.beginPath();
      ctx.moveTo(d * cell + ox, oy - 2 * cell);
      ctx.lineTo(d * cell - (rows + 4) * cell + ox, (rows + 2) * cell + oy);
      ctx.stroke();
    }

    // Diamond nodes at each lattice intersection.
    const nodeHalf = cell * 0.22;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox;
        const cy = row * cell + oy;
        const idx = Math.floor(rand() * fgColors.length);
        ctx.fillStyle = fgColors[(idx + 1) % fgColors.length];
        ctx.beginPath();
        ctx.moveTo(cx, cy - nodeHalf);
        ctx.lineTo(cx + nodeHalf, cy);
        ctx.lineTo(cx, cy + nodeHalf);
        ctx.lineTo(cx - nodeHalf, cy);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
