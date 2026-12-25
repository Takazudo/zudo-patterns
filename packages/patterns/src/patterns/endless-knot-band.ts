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
    defaultValue: 96,
  },
  {
    type: 'slider',
    key: 'cordWidth',
    label: 'Cord Width',
    min: 3,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  granularityParam(),
];

/**
 * Endless knot band — a grid of the eternal/endless knot, a closed lattice of
 * over-under horizontal and vertical bands forming the classic auspicious knot.
 * Bands are drawn then crossings are redrawn on top to fake the weave.
 */
// scheme-mode: semantic — bg + band colors from fg pool
export const endlessKnotBand: PatternGenerator = {
  name: 'endless-knot-band',
  displayName: 'Endless Knot',
  description: 'Grid of endless/eternal knots woven from over-under bands',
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
    const r = knotSize * 0.5;

    ctx.lineWidth = cordWidth;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * knotSize + knotSize / 2;
        const cy = row * knotSize + knotSize / 2;
        const colorBase = Math.floor(rand() * fgColors.length);
        if (cx < -knotSize || cx > width + knotSize || cy < -knotSize || cy > height + knotSize) continue;

        const u = r * 0.45;
        // Two interlocking rounded rectangles offset on the diagonals.
        const horizColor = fgColors[colorBase % fgColors.length];
        const vertColor = fgColors[(colorBase + 1) % fgColors.length];

        ctx.strokeStyle = horizColor;
        ctx.strokeRect(cx - r * 0.7, cy - u, r * 1.4, u * 2);
        ctx.strokeStyle = vertColor;
        ctx.strokeRect(cx - u, cy - r * 0.7, u * 2, r * 1.4);

        // Inner crossing loops to give the endless-knot interlace look.
        ctx.strokeStyle = horizColor;
        ctx.strokeRect(cx - r * 0.35, cy - u * 0.5, r * 0.7, u);
        // Redraw vertical band ends on top at the four outer crossings (fake over).
        ctx.strokeStyle = vertColor;
        ctx.beginPath();
        ctx.moveTo(cx - u, cy - r * 0.7);
        ctx.lineTo(cx + u, cy - r * 0.7);
        ctx.moveTo(cx - u, cy + r * 0.7);
        ctx.lineTo(cx + u, cy + r * 0.7);
        ctx.stroke();
      }
    }
  },
};
