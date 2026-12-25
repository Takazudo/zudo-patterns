import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tileSize',
    label: 'Tile Size',
    min: 20,
    max: 120,
    step: 1,
    defaultValue: 52,
  },
  {
    // Recursion depth of the Conway pinwheel subdivision per tile.
    type: 'slider',
    key: 'depth',
    label: 'Subdivision Depth',
    min: 0,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Edge Width',
    min: 0,
    max: 3,
    step: 0.25,
    defaultValue: 0.75,
  },
  colorOffsetParam(),
  granularityParam(),
];

interface Tri {
  ax: number; ay: number; bx: number; by: number; cx: number; cy: number;
}

/**
 * Pinwheel fractal tiling — Conway's pinwheel substitution: each 1:2:√5 right
 * triangle splits into five smaller copies at irrational rotation, producing the
 * famous statistically-rotation-invariant aperiodic tiling. Triangles are colored
 * by recursion-parity for a self-similar pinwheel texture.
 */
// scheme-mode: semantic
export const pinwheelFractalTiling: PatternGenerator = {
  name: 'pinwheel-fractal-tiling',
  displayName: 'Pinwheel Fractal Tiling',
  description: 'Conway pinwheel substitution of √5 right triangles, self-similar',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tileSize = getParam(options, paramDefs, 'tileSize') / granularity;
    const depth = Math.round(getParam(options, paramDefs, 'depth'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    ctx.lineWidth = lineWidth;
    ctx.lineJoin = 'round';

    const subdivide = (t: Tri, level: number, parity: number): void => {
      if (level <= 0) {
        // Color pick — consume rand() unconditionally.
        const pick = Math.floor(rand() * fgColors.length);
        ctx.beginPath();
        ctx.moveTo(t.ax, t.ay);
        ctx.lineTo(t.bx, t.by);
        ctx.lineTo(t.cx, t.cy);
        ctx.closePath();
        ctx.fillStyle = fgColors[(pick + colorOffset + parity) % fgColors.length];
        ctx.fill();
        if (lineWidth > 0) {
          ctx.strokeStyle = fgColors[(pick + colorOffset + parity + 1) % fgColors.length];
          ctx.stroke();
        }
        return;
      }
      // Pinwheel subdivision of a 1:2:√5 right triangle into 5 children.
      // Right angle at A. AB is the short leg, AC the long leg.
      const { ax, ay, bx, by, cx, cy } = t;
      const m = (p: number, q: number, r = 0.5) => p + (q - p) * r;
      // Key points along edges.
      const p1x = m(ax, cx, 0.5), p1y = m(ay, cy, 0.5); // midpoint AC
      const p2x = m(ax, cx, 0.25), p2y = m(ay, cy, 0.25);
      const p3x = m(bx, cx, 0.5), p3y = m(by, cy, 0.5); // midpoint BC
      const p4x = m(ax, bx, 0.5), p4y = m(ay, by, 0.5); // midpoint AB
      subdivide({ ax: p2x, ay: p2y, bx: ax, by: ay, cx: p4x, cy: p4y }, level - 1, parity + 1);
      subdivide({ ax: p4x, ay: p4y, bx: bx, by: by, cx: p2x, cy: p2y }, level - 1, parity);
      subdivide({ ax: p3x, ay: p3y, bx: p4x, by: p4y, cx: bx, cy: by }, level - 1, parity + 1);
      subdivide({ ax: p1x, ay: p1y, bx: p3x, by: p3y, cx: p4x, cy: p4y }, level - 1, parity);
      subdivide({ ax: cx, ay: cy, bx: p1x, by: p1y, cx: p3x, cy: p3y }, level - 1, parity + 1);
    };

    const cell = tileSize;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const ox = col * cell;
        const oy = row * cell;
        if (ox < -cell || ox > width + cell || oy < -cell || oy > height + cell) {
          rand();
          continue;
        }
        // Two right triangles forming the base cell, alternating orientation.
        const flip = (row + col) % 2 === 0;
        if (flip) {
          subdivide({ ax: ox, ay: oy, bx: ox + cell, by: oy, cx: ox, cy: oy + cell }, depth, 0);
          subdivide({ ax: ox + cell, ay: oy + cell, bx: ox, by: oy + cell, cx: ox + cell, cy: oy }, depth, 1);
        } else {
          subdivide({ ax: ox + cell, ay: oy, bx: ox + cell, by: oy + cell, cx: ox, cy: oy }, depth, 0);
          subdivide({ ax: ox, ay: oy + cell, bx: ox, by: oy, cx: ox + cell, cy: oy + cell }, depth, 1);
        }
      }
    }
  },
};
