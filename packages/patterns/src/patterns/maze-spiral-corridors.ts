import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'turns',
    label: 'Spiral Turns',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'corridorWidth',
    label: 'Corridor Width',
    min: 0.04,
    max: 0.22,
    step: 0.01,
    defaultValue: 0.1,
  },
  {
    type: 'slider',
    key: 'colorJitter',
    label: 'Color Jitter',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
];

/**
 * Spiral Corridor Maze — each grid cell is packed with a rectangular spiral
 * corridor (a square involute polyline winding inward), each cell randomly
 * mirrored so neighbouring spirals interlock into a continuous winding
 * path-tangle reminiscent of a Greek-key labyrinth.
 */
// scheme-mode: semantic — bg + spiral corridor strokes from fg pool
export const mazeSpiralCorridors: PatternGenerator = {
  name: 'maze-spiral-corridors',
  displayName: 'Spiral Corridor Maze',
  description:
    'Grid of inward rectangular spiral corridors, each cell randomly mirrored so the square involutes interlock into a continuous Greek-key path-tangle.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const turns = Math.max(2, Math.round(getParam(options, paramDefs, 'turns')));
    const corridorFrac = getParam(options, paramDefs, 'corridorWidth');
    const colorJitter = getParam(options, paramDefs, 'colorJitter');

    const cell = Math.max(width, height) / 6 / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'square';
    ctx.lineJoin = 'miter';
    ctx.lineWidth = cell * corridorFrac;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x0 = col * cell + ox;
        const y0 = row * cell + oy;

        // Consume rand() unconditionally for PRNG stability.
        const flip = rand() < 0.5 ? 1 : -1;
        const colorPick = rand();

        if (x0 < -cell || x0 > width + cell || y0 < -cell || y0 > height + cell) continue;

        const baseIdx = Math.floor(colorPick * fgColors.length);
        const jitterIdx = (baseIdx + Math.round(colorJitter * (col + row) * 2)) % fgColors.length;
        ctx.strokeStyle = fgColors[((jitterIdx % fgColors.length) + fgColors.length) % fgColors.length];

        const cx = x0 + cell / 2;
        const cy = y0 + cell / 2;

        // Build a square involute: each leg shrinks as it winds toward center.
        ctx.beginPath();
        let px = cx - (cell / 2) * 0.9 * flip;
        let py = cy - (cell / 2) * 0.9;
        ctx.moveTo(px, py);
        const step = (cell * 0.9) / (turns * 2 + 1);
        let len = cell * 0.9;
        let dir = 0; // 0:right 1:down 2:left 3:up
        for (let s = 0; s < turns * 2; s++) {
          const reach = len;
          switch (dir) {
            case 0:
              px += reach * flip;
              break;
            case 1:
              py += reach;
              break;
            case 2:
              px -= reach * flip;
              break;
            case 3:
              py -= reach;
              break;
          }
          ctx.lineTo(px, py);
          dir = (dir + 1) % 4;
          if (dir === 0 || dir === 2) len -= step;
          if (dir === 1 || dir === 3) len -= step;
          if (len <= step) break;
        }
        ctx.stroke();
      }
    }
  },
};
