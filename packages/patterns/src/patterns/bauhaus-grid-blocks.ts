import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'shapeChance',
    label: 'Shape Density',
    min: 0.2,
    max: 1,
    step: 0.05,
    defaultValue: 0.7,
  },
  granularityParam(),
];

/**
 * Bauhaus grid blocks — a square lattice where each cell carries one bold
 * primary-color motif: a filled square, a quarter circle, a half circle, or a
 * triangle. Echoes the Bauhaus vocabulary of reduced geometric forms.
 */
// scheme-mode: semantic — bg + all motif fills from fg pool
export const bauhausGridBlocks: PatternGenerator = {
  name: 'bauhaus-grid-blocks',
  displayName: 'Bauhaus Grid Blocks',
  description: 'Bold primary-color squares, circles and triangles on a strict grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const shapeChance = getParam(options, paramDefs, 'shapeChance');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / gridDivisions) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;

        const present = rand();
        const shapeKind = Math.floor(rand() * 4);
        const colorIdx = Math.floor(rand() * fgColors.length);
        const rot = Math.floor(rand() * 4);

        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;
        if (present > shapeChance) continue;

        ctx.fillStyle = fgColors[colorIdx % fgColors.length];

        if (shapeKind === 0) {
          ctx.fillRect(x, y, cell, cell);
        } else if (shapeKind === 1) {
          // quarter circle anchored to one corner of the cell
          const corners = [
            [x, y],
            [x + cell, y],
            [x + cell, y + cell],
            [x, y + cell],
          ];
          const [acx, acy] = corners[rot];
          ctx.save();
          ctx.beginPath();
          ctx.rect(x, y, cell, cell);
          ctx.clip();
          ctx.beginPath();
          ctx.moveTo(acx, acy);
          ctx.arc(acx, acy, cell, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        } else if (shapeKind === 2) {
          // half circle on one edge
          const cx = x + cell / 2;
          const cy = y + cell / 2;
          ctx.beginPath();
          ctx.arc(cx, cy, cell / 2, (rot * Math.PI) / 2, (rot * Math.PI) / 2 + Math.PI);
          ctx.closePath();
          ctx.fill();
        } else {
          // triangle filling half the cell
          const pts = [
            [[x, y], [x + cell, y], [x, y + cell]],
            [[x + cell, y], [x + cell, y + cell], [x, y]],
            [[x + cell, y + cell], [x, y + cell], [x + cell, y]],
            [[x, y + cell], [x, y], [x + cell, y + cell]],
          ][rot];
          ctx.beginPath();
          ctx.moveTo(pts[0][0], pts[0][1]);
          ctx.lineTo(pts[1][0], pts[1][1]);
          ctx.lineTo(pts[2][0], pts[2][1]);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
