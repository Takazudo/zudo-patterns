import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'knotSize',
    label: 'Knot Size',
    min: 50,
    max: 220,
    step: 4,
    defaultValue: 100,
  },
  {
    type: 'slider',
    key: 'cordWidth',
    label: 'Cord Width',
    min: 3,
    max: 18,
    step: 1,
    defaultValue: 8,
  },
  granularityParam(),
];

/**
 * Carrick bend knot — a grid of the symmetric carrick decorative knot, two
 * loops interlaced in an over-under square. Each knot draws both loops, then
 * the four crossing junctions are redrawn on top to fake the weave.
 */
// scheme-mode: semantic — bg + cord colors from fg pool
export const carrickBendKnot: PatternGenerator = {
  name: 'carrick-bend-knot',
  displayName: 'Carrick Bend Knot',
  description: 'Grid of symmetric carrick decorative knots with over-under crossings',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const knotSize = getParam(options, paramDefs, 'knotSize') / granularity;
    const cordWidth = getParam(options, paramDefs, 'cordWidth') / granularity;

    const cols = Math.ceil(width / knotSize) + 4;
    const rows = Math.ceil(height / knotSize) + 4;
    const r = knotSize * 0.3;

    ctx.lineWidth = cordWidth;
    ctx.lineCap = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * knotSize + knotSize / 2;
        const cy = row * knotSize + knotSize / 2;
        const colorBase = Math.floor(rand() * fgColors.length);
        if (cx < -knotSize || cx > width + knotSize || cy < -knotSize || cy > height + knotSize) continue;

        const off = r * 0.7;
        // Two interlaced loops offset along the two diagonals.
        const loops = [
          { dx: -off, dy: -off, c: colorBase },
          { dx: off, dy: off, c: colorBase + 1 },
          { dx: off, dy: -off, c: colorBase + 2 },
          { dx: -off, dy: off, c: colorBase + 3 },
        ];
        for (const lp of loops) {
          ctx.strokeStyle = fgColors[lp.c % fgColors.length];
          ctx.beginPath();
          ctx.arc(cx + lp.dx, cy + lp.dy, r, 0, Math.PI * 2);
          ctx.stroke();
        }

        // Redraw the central crossing region segments on top (fake over).
        ctx.strokeStyle = fgColors[colorBase % fgColors.length];
        ctx.beginPath();
        ctx.arc(cx - off, cy - off, r, -Math.PI / 4, Math.PI / 2);
        ctx.stroke();
        ctx.strokeStyle = fgColors[(colorBase + 1) % fgColors.length];
        ctx.beginPath();
        ctx.arc(cx + off, cy + off, r, Math.PI * 0.75, Math.PI * 1.5);
        ctx.stroke();
      }
    }
  },
};
