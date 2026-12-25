import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 8, max: 48, step: 1, defaultValue: 20 },
  { type: 'slider', key: 'gap', label: 'Gap', min: 0, max: 0.4, step: 0.02, defaultValue: 0.12 },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * Square Spiral Tiles — squares placed on a grid but visited in an Ulam square
 * spiral order from the center outward. Color advances with spiral index so the
 * coloring winds around the canvas in concentric square rings.
 */
// scheme-mode: semantic — bg fill + grid squares colored by Ulam-spiral index
export const squareSpiralTiles: PatternGenerator = {
  name: 'square-spiral-tiles',
  displayName: 'Square Spiral Tiles',
  description:
    'A grid of square tiles colored in the order they spiral outward from the center, winding around in a square coil',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const tileSize = getParam(options, paramDefs, 'tileSize');
    const gap = getParam(options, paramDefs, 'gap');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const cell = Math.max(4, tileSize) / granularity;
    const inner = cell * (1 - gap);

    // Grid dimensions; +4 to cover edges. Use an odd count so the spiral has a
    // true center cell.
    let cols = Math.ceil(width / cell) + 4;
    let rows = Math.ceil(height / cell) + 4;
    if (cols % 2 === 0) cols++;
    if (rows % 2 === 0) rows++;

    const cx = Math.floor(cols / 2);
    const cy = Math.floor(rows / 2);
    // Center the grid on the canvas.
    const originX = width / 2 - cx * cell - cell / 2;
    const originY = height / 2 - cy * cell - cell / 2;

    ctx.lineJoin = 'miter';

    // Walk an Ulam square spiral, assigning an index to each visited cell.
    const total = cols * rows;
    let x = cx;
    let y = cy;
    let idx = 0;
    let stepLen = 1;
    // Directions: right, up, left, down.
    const dirs = [
      [1, 0],
      [0, -1],
      [-1, 0],
      [0, 1],
    ];

    const drawCell = (gx: number, gy: number, i: number): void => {
      if (gx < 0 || gx >= cols || gy < 0 || gy >= rows) return;
      const px = originX + gx * cell + (cell - inner) / 2;
      const py = originY + gy * cell + (cell - inner) / 2;
      if (px < -cell || px > width + cell || py < -cell || py > height + cell) return;
      // Ring index drives color; advance through the fg pool by ring.
      const ring = Math.floor(Math.sqrt(i));
      ctx.fillStyle = fgColors[(colorOffset + ring) % fgColors.length];
      ctx.fillRect(px, py, inner, inner);
    };

    // Always paint the center first so 64×64 is non-empty.
    drawCell(x, y, 0);
    idx = 1;

    let dir = 0;
    let safety = 0;
    while (idx < total && safety < total * 2) {
      // Two legs per step length, then increase length.
      for (let leg = 0; leg < 2; leg++) {
        const [dx, dy] = dirs[dir % 4];
        for (let s = 0; s < stepLen; s++) {
          x += dx;
          y += dy;
          // Consume rand() unconditionally for PRNG stability.
          const _u = rand();
          void _u;
          if (idx < total) drawCell(x, y, idx);
          idx++;
          safety++;
        }
        dir++;
      }
      stepLen++;
    }
  },
};
