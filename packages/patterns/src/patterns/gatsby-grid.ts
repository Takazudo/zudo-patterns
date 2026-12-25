import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 4,
    step: 0.1,
    defaultValue: 1.5,
  },
  {
    key: 'dotSize',
    label: 'Dot Size',
    type: 'slider',
    min: 0,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.08,
  },
  colorOffsetParam(),
];

const BASE_TILE = 60;

/**
 * gatsby-grid — Gatsby diamond-and-line lattice with dots.
 * A rotated lattice of crossing lines forms a diamond grid; each lattice
 * intersection carries an accent dot, evoking 1920s Gatsby wallpaper.
 */
// scheme-mode: semantic — bg from palette[0]; lattice lines + dots from fg pool
export const gatsbyGrid: PatternGenerator = {
  name: 'gatsby-grid',
  displayName: 'Gatsby Grid',
  description: 'Diamond-and-line Art-Deco lattice with accent dots',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tile = Math.max(12, BASE_TILE * granularity);
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const dotRatio = getParam(options, paramDefs, 'dotSize');
    const dotR = tile * dotRatio;

    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const baseShift = Math.floor(rand() * fgColors.length);
    const lineColor = fgColors[wrapIndex(colorOffset + baseShift, fgColors.length)];
    const dotColor = fgColors[wrapIndex(colorOffset + baseShift + 1, fgColors.length)];

    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'butt';

    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, tile);

    // Diamond lattice: draw two families of diagonal lines.
    ctx.strokeStyle = lineColor;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * tile + ox;
        const y = row * tile + oy;
        if (x > width + tile || x + tile < -tile) continue;
        ctx.beginPath();
        ctx.moveTo(x, y + tile / 2);
        ctx.lineTo(x + tile / 2, y);
        ctx.lineTo(x + tile, y + tile / 2);
        ctx.lineTo(x + tile / 2, y + tile);
        ctx.closePath();
        ctx.stroke();
      }
    }

    // Accent dots at the diamond corners (grid intersections).
    if (dotR > 0.4) {
      ctx.fillStyle = dotColor;
      for (let row = -2; row < rows; row++) {
        for (let col = -2; col < cols; col++) {
          const cx = col * tile + tile / 2 + ox;
          const cy = row * tile + tile / 2 + oy;
          if (cx < -dotR || cx > width + dotR || cy < -dotR || cy > height + dotR) continue;
          ctx.beginPath();
          ctx.arc(cx, cy, dotR, 0, 2 * Math.PI);
          ctx.fill();
        }
      }
    }
  },
};
