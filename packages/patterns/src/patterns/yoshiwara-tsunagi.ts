import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 4,
    step: 0.25,
    defaultValue: 1.5,
  },
  colorOffsetParam(),
];

// Yoshiwara-tsunagi (linked Yoshiwara rings): square-cornered rings whose
// corners are notched so adjacent rings interlock into a continuous chain
// lattice — the bold geometric "linked rings" of the Yoshiwara quarter.
// scheme-mode: semantic — bg fill + interlocking notched-square rings from fg pool
export const yoshiwaraTsunagi: PatternGenerator = {
  name: 'yoshiwara-tsunagi',
  displayName: 'Yoshiwara Tsunagi',
  description: 'Linked Yoshiwara rings — square-cornered loops with notched corners that interlock into an endless chain lattice, a bold geometric tsunagi.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, cell * 0.05);
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const palette = fgColors.length > 0 ? fgColors : ['#000000'];
    const pick = (i: number): string => palette[wrapIndex(i + colorOffset, palette.length)];

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;

    ctx.lineWidth = lw;
    ctx.lineJoin = 'miter';

    const half = cell * 0.5;
    const notch = cell * 0.18; // corner gap so neighbours interlock

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * cell + ox;
        const cy = row * cell + oy;
        ctx.strokeStyle = pick(row + col);
        // Square ring drawn as four corner-brackets leaving notched gaps.
        const corners: Array<[number, number]> = [
          [cx - half, cy - half],
          [cx + half, cy - half],
          [cx + half, cy + half],
          [cx - half, cy + half],
        ];
        for (let i = 0; i < 4; i++) {
          const [x, y] = corners[i];
          const [nx, ny] = corners[(i + 1) % 4];
          const [px, py] = corners[(i + 3) % 4];
          const dirNx = Math.sign(nx - x);
          const dirNy = Math.sign(ny - y);
          const dirPx = Math.sign(px - x);
          const dirPy = Math.sign(py - y);
          // Bracket: from notch along previous edge, into corner, out along next edge.
          ctx.beginPath();
          ctx.moveTo(x + dirPx * notch, y + dirPy * notch);
          ctx.lineTo(x, y);
          ctx.lineTo(x + dirNx * notch, y + dirNy * notch);
          ctx.stroke();
        }
      }
    }
  },
};
