import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, shuffleArray, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'maxDepth',
    label: 'Max Depth',
    type: 'slider',
    min: 4,
    max: 14,
    step: 1,
    defaultValue: 10,
    modulationProfile: 'structural',
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 4,
    step: 0.5,
    defaultValue: 1.5,
  },
  granularityParam(),
];

/**
 * Lévy C curve: a recursive fractal that replaces each segment with two
 * segments meeting at a 90° apex (each scaled by 1/√2). The curve is tiled in a
 * grid so the canvas is filled even at small sizes.
 */
// scheme-mode: semantic — bg + C-curve strokes from fg pool, one color per grid cell
export const levyCurve: PatternGenerator = {
  name: 'levy-curve',
  displayName: 'Lévy C-Curve',
  description: 'Grid of C-shaped fractal curves that fold back on themselves into intricate, crystalline scrollwork',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const maxDepth = getParam(options, paramDefs, 'maxDepth');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colors = shuffleArray(fgColors, rand);

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Granularity scales tile count: higher => more, smaller curves.
    const tiles = Math.max(1, Math.round(2 * granularity));
    const cellW = width / tiles;
    const cellH = height / tiles;

    // Bound recursion so segment count (2^depth) stays under a per-cell budget
    // tied to canvas area — terminates cheaply at every size, non-empty at 64x64.
    const budget = Math.floor(Math.log2(Math.max(4, width * height)));
    const depth = Math.max(2, Math.min(maxDepth, budget));

    const drawC = (
      x1: number, y1: number, x2: number, y2: number, d: number, color: string,
    ): void => {
      if (d <= 0) {
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        return;
      }
      // Apex: rotate the segment endpoint by -45° about the midpoint, scaled 1/√2.
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      const dx = (x2 - x1) / 2;
      const dy = (y2 - y1) / 2;
      // Perpendicular gives the right-angle apex.
      const ax = mx - dy;
      const ay = my + dx;
      drawC(x1, y1, ax, ay, d - 1, color);
      drawC(ax, ay, x2, y2, d - 1, color);
    };

    for (let ty = 0; ty < tiles; ty++) {
      for (let tx = 0; tx < tiles; tx++) {
        const idx = ty * tiles + tx;
        const color = colors[idx % colors.length];
        ctx.strokeStyle = lighten(color, 0.05);
        ctx.lineWidth = lineWidth;
        // Start segment centred in the cell, sized to leave room for the curve bulge.
        const cx = tx * cellW + cellW / 2;
        const cy = ty * cellH + cellH * 0.62;
        const seg = Math.min(cellW, cellH) * 0.5;
        drawC(cx - seg / 2, cy, cx + seg / 2, cy, depth, color);
      }
    }
  },
};
