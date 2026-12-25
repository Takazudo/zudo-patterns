import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'strokeRatio',
    label: 'Stroke Weight',
    min: 0.04,
    max: 0.18,
    step: 0.01,
    defaultValue: 0.09,
  },
  granularityParam(),
];

/**
 * Star-of-David lattice — each cell holds a hexagram (two overlaid
 * equilateral triangles, one upright + one inverted), stroked as outlines.
 */
// scheme-mode: semantic — bg + hexagram strokes from fg pool
export const starOfDavidLattice: PatternGenerator = {
  name: 'star-of-david-lattice',
  displayName: 'Star Of David Lattice',
  description: 'Grid of interlocking hexagram (Star of David) outlines',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const strokeRatio = getParam(options, paramDefs, 'strokeRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const r = cell * 0.44;

    ctx.lineWidth = cell * strokeRatio;
    ctx.lineJoin = 'round';

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const triangle = (cx: number, cy: number, flip: boolean) => {
      ctx.beginPath();
      for (let i = 0; i < 3; i++) {
        const a = (2 * Math.PI * i) / 3 + (flip ? Math.PI / 2 : -Math.PI / 2);
        const px = cx + Math.cos(a) * r;
        const py = cy + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const colorIndex = Math.floor(rand() * fgColors.length);
        ctx.strokeStyle = fgColors[colorIndex % fgColors.length];

        triangle(cx, cy, false);
        triangle(cx, cy, true);
      }
    }
  },
};
