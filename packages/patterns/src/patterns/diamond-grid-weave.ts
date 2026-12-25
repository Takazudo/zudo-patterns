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
    max: 20,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'inset',
    label: 'Diamond Inset',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.12,
  },
  granularityParam(),
];

/**
 * Diamond grid — a regular grid of rotated-square diamonds with a small
 * gap between them, reading as a woven diamond lattice. Each diamond
 * pulls a foreground color.
 */
// scheme-mode: semantic — bg + diamond fills from fg pool
export const diamondGridWeave: PatternGenerator = {
  name: 'diamond-grid-weave',
  displayName: 'Diamond Grid Weave',
  description: 'Regular grid of inset diamonds reading as a woven lattice',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = Math.round(getParam(options, paramDefs, 'divisions'));
    const inset = getParam(options, paramDefs, 'inset');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / divisions) / granularity;
    const half = (cell / 2) * (1 - inset);

    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;

        const idx = Math.floor(rand() * fgColors.length);
        ctx.fillStyle = fgColors[idx % fgColors.length];
        ctx.beginPath();
        ctx.moveTo(cx, cy - half);
        ctx.lineTo(cx + half, cy);
        ctx.lineTo(cx, cy + half);
        ctx.lineTo(cx - half, cy);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
