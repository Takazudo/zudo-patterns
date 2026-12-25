import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellDivisions',
    label: 'Cell Divisions',
    type: 'slider',
    min: 5,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  granularityParam(),
  {
    // Interlace band width as fraction of cell — the woven ribbon thickness.
    key: 'bandWidth',
    label: 'Band Width',
    type: 'slider',
    min: 0.08,
    max: 0.32,
    step: 0.01,
    defaultValue: 0.18,
  },
  {
    // Arc radius of the quarter-loops, as fraction of cell. Controls the knot curl.
    key: 'curl',
    label: 'Knot Curl',
    type: 'slider',
    min: 0.3,
    max: 0.7,
    step: 0.02,
    defaultValue: 0.5,
  },
  {
    // Per-seed color rotation through the fg pool.
    key: 'colorShift',
    label: 'Color Shift',
    type: 'slider',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 0,
    advanced: true,
  },
];

/**
 * Knotted Tessellation — a continuous interlaced ribbon built from per-cell
 * quarter-arc loops whose orientation alternates checkerboard-style, producing an
 * over-under Celtic/Islamic knotwork that tessellates seamlessly. STATIC.
 */
// scheme-mode: semantic — bg + ribbon colors from fg pool
export const knottedTessellation: PatternGenerator = {
  name: 'knotted-tessellation',
  displayName: 'Knotted Tessellation',
  description: 'Continuous over-under knotwork ribbon woven from alternating quarter-arc loops',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const granularity = getParam(options, paramDefs, 'granularity');
    const bandWidth = getParam(options, paramDefs, 'bandWidth');
    const curl = getParam(options, paramDefs, 'curl');
    const colorShift = Math.round(getParam(options, paramDefs, 'colorShift'));

    const cell = Math.max(width, height) / cellDivisions / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const lw = Math.max(1.5, cell * bandWidth);
    const ar = cell * curl;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        const pick = Math.floor(rand() * fgColors.length);
        const color = fgColors[(pick + colorShift) % fgColors.length];

        // Two opposite quarter arcs per cell; orientation flips on a checkerboard
        // so adjacent cells' arcs join into continuous interlaced loops.
        const flip = (row + col) % 2 === 0;

        ctx.strokeStyle = color;
        ctx.lineWidth = lw;
        ctx.beginPath();
        if (flip) {
          // Arc centered at top-left and bottom-right corners.
          ctx.arc(x, y, ar, 0, Math.PI / 2);
          ctx.moveTo(x + cell, y + cell);
          ctx.arc(x + cell, y + cell, ar, Math.PI, Math.PI * 1.5);
        } else {
          // Arc centered at top-right and bottom-left corners.
          ctx.arc(x + cell, y, ar, Math.PI / 2, Math.PI);
          ctx.moveTo(x, y + cell);
          ctx.arc(x, y + cell, ar, Math.PI * 1.5, Math.PI * 2);
        }
        ctx.stroke();

        // Center highlight stripe along the ribbon.
        ctx.strokeStyle = withAlpha(lighten(color, 0.45), 0.4);
        ctx.lineWidth = lw * 0.35;
        ctx.beginPath();
        if (flip) {
          ctx.arc(x, y, ar, 0, Math.PI / 2);
          ctx.moveTo(x + cell, y + cell);
          ctx.arc(x + cell, y + cell, ar, Math.PI, Math.PI * 1.5);
        } else {
          ctx.arc(x + cell, y, ar, Math.PI / 2, Math.PI);
          ctx.moveTo(x, y + cell);
          ctx.arc(x, y + cell, ar, Math.PI * 1.5, Math.PI * 2);
        }
        ctx.stroke();
      }
    }
  },
};
