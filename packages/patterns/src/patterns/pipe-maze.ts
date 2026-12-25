import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions', min: 6, max: 28, step: 1, defaultValue: 14 },
  { type: 'slider', key: 'pipeWidth', label: 'Pipe Width', min: 0.1, max: 0.4, step: 0.02, defaultValue: 0.2 },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Pipe maze — each grid cell holds one pipe tile: a straight (horizontal or
 * vertical) or an elbow connecting two adjacent edges. A seeded draw picks the
 * tile kind/orientation, producing a connected pipework illusion. Granularity
 * sizes the cell.
 */
// scheme-mode: semantic — bg as wall, one fg color strokes the pipes
export const pipeMaze: PatternGenerator = {
  name: 'pipe-maze',
  displayName: 'Pipe Maze',
  description: 'Connected pipe segments — straights and elbows on a grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = Math.max(4, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const pipeWidthFrac = getParam(options, paramDefs, 'pipeWidth');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.min(width, height) / divisions) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const pipeColor = fgColors[colorOffset % fgColors.length];
    ctx.strokeStyle = pipeColor;
    ctx.lineWidth = Math.max(1, cell * pipeWidthFrac);
    ctx.lineCap = 'round';

    const half = cell / 2;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        const cx = x + half;
        const cy = y + half;
        const onCanvas = x >= -cell && x <= width + cell && y >= -cell && y <= height + cell;
        // 0,1: straights; 2-5: elbows.
        const kind = Math.floor(rand() * 6);
        if (!onCanvas) continue;

        ctx.beginPath();
        switch (kind) {
          case 0: // horizontal straight
            ctx.moveTo(x, cy);
            ctx.lineTo(x + cell, cy);
            break;
          case 1: // vertical straight
            ctx.moveTo(cx, y);
            ctx.lineTo(cx, y + cell);
            break;
          case 2: // elbow N-E
            ctx.moveTo(cx, y);
            ctx.quadraticCurveTo(cx, cy, x + cell, cy);
            break;
          case 3: // elbow E-S
            ctx.moveTo(x + cell, cy);
            ctx.quadraticCurveTo(cx, cy, cx, y + cell);
            break;
          case 4: // elbow S-W
            ctx.moveTo(cx, y + cell);
            ctx.quadraticCurveTo(cx, cy, x, cy);
            break;
          default: // elbow W-N
            ctx.moveTo(x, cy);
            ctx.quadraticCurveTo(cx, cy, cx, y);
            break;
        }
        ctx.stroke();
      }
    }
  },
};
