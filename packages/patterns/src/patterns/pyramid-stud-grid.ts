import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 5,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'studGap',
    label: 'Stud Gap',
    min: 0,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.12,
  },
  granularityParam(),
];

/**
 * Pyramid Stud Grid — a lattice of embossed square pyramids. Each cell is a
 * stud whose four triangular faces share an apex at the cell center; the four
 * faces are tinted light→dark (top/right/bottom/left) so each stud reads as a
 * raised 3-D pyramid catching a top-left light.
 */
// scheme-mode: semantic — bg + per-stud base color from fg pool, faces shaded
export const pyramidStudGrid: PatternGenerator = {
  name: 'pyramid-stud-grid',
  displayName: 'Pyramid Stud Grid',
  description: 'Lattice of embossed square pyramids with four light-to-dark facets implying raised 3-D studs',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions') as number;
    const studGap = getParam(options, paramDefs, 'studGap') as number;
    const granularity = getParam(options, paramDefs, 'granularity') as number;

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const inset = cell * studGap * 0.5;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x0 = col * cell + ox + inset;
        const y0 = row * cell + oy + inset;
        const x1 = (col + 1) * cell + ox - inset;
        const y1 = (row + 1) * cell + oy - inset;
        const cx = (x0 + x1) / 2;
        const cy = (y0 + y1) / 2;

        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) {
          rand();
          continue;
        }

        const base = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

        // top face (lightest)
        ctx.fillStyle = lighten(base, 0.35);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y0);
        ctx.lineTo(cx, cy);
        ctx.closePath();
        ctx.fill();

        // right face
        ctx.fillStyle = darken(base, 0.78);
        ctx.beginPath();
        ctx.moveTo(x1, y0);
        ctx.lineTo(x1, y1);
        ctx.lineTo(cx, cy);
        ctx.closePath();
        ctx.fill();

        // bottom face (darkest)
        ctx.fillStyle = darken(base, 0.55);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x0, y1);
        ctx.lineTo(cx, cy);
        ctx.closePath();
        ctx.fill();

        // left face
        ctx.fillStyle = lighten(base, 0.1);
        ctx.beginPath();
        ctx.moveTo(x0, y1);
        ctx.lineTo(x0, y0);
        ctx.lineTo(cx, cy);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
