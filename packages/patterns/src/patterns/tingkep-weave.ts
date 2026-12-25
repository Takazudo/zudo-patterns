import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 4,
    max: 22,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'stripWidth',
    label: 'Strip Width',
    min: 0.4,
    max: 0.95,
    step: 0.02,
    defaultValue: 0.74,
  },
  {
    type: 'slider',
    key: 'shadeDepth',
    label: 'Over/Under Shade',
    min: 0,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.3,
  },
  granularityParam(),
];

/**
 * Tingkep Weave — Indonesian plaited-bamboo basketry (anyaman): horizontal and
 * vertical strips woven in a checkerboard over-under interlace. At each lattice
 * cell one strip passes OVER the other; the under-strip is shaded at the crossing
 * to fake the woven depth, alternating ownership like a real plait.
 */
// scheme-mode: semantic — warp / weft strip colors from fg pool
export const tingkepWeave: PatternGenerator = {
  name: 'tingkep-weave',
  displayName: 'Tingkep Weave',
  description: 'Plaited-bamboo over-under interlace of woven warp and weft strips',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const stripWidth = getParam(options, paramDefs, 'stripWidth');
    const shadeDepth = getParam(options, paramDefs, 'shadeDepth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const warp = fgColors[0 % fgColors.length];
    const weft = fgColors[1 % fgColors.length];
    const inset = (cell * (1 - stripWidth)) / 2;
    const sw = cell - inset * 2;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x0 = col * cell + ox;
        const y0 = row * cell + oy;
        // consume rand unconditionally for PRNG stability
        const flip = rand() < 0.5;
        if (x0 < -cell || x0 > width + cell || y0 < -cell || y0 > height + cell) continue;

        const horizOver = ((((row + col) % 2) + 2) % 2 === 0) !== flip;

        const drawHoriz = () => {
          ctx.fillStyle = weft;
          ctx.fillRect(x0, y0 + inset, cell, sw);
        };
        const drawVert = () => {
          ctx.fillStyle = warp;
          ctx.fillRect(x0 + inset, y0, sw, cell);
        };

        if (horizOver) {
          drawVert();
          drawHoriz();
          if (shadeDepth > 0) {
            // shade the under (vertical) strip edges where the over-strip crosses
            ctx.fillStyle = withAlpha(warp, shadeDepth);
            ctx.fillRect(x0 + inset, y0 + inset, sw, sw);
          }
        } else {
          drawHoriz();
          drawVert();
          if (shadeDepth > 0) {
            ctx.fillStyle = withAlpha(weft, shadeDepth);
            ctx.fillRect(x0 + inset, y0 + inset, sw, sw);
          }
        }
      }
    }
  },
};
