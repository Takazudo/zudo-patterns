import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'wallRatio',
    label: 'Recess Wall',
    min: 0.1,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.22,
  },
  granularityParam(),
];

/**
 * Sunken Panel Grid — a wall of recessed (inset) panels. Each cell is a hole
 * pushed INTO the surface: the top/left inner walls fall in shadow and the
 * bottom/right inner walls catch light (the inverse of a raised bevel), with a
 * flat sunken floor. The result reads as a coffered / sunken-panel surface.
 */
// scheme-mode: semantic — bg + per-panel color from fg pool, inverted bevel walls
export const sunkenPanelGrid: PatternGenerator = {
  name: 'sunken-panel-grid',
  displayName: 'Sunken Panel Grid',
  description: 'Wall of recessed coffered panels with inverted bevel walls pushing each cell into the surface',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions') as number;
    const wallRatio = getParam(options, paramDefs, 'wallRatio') as number;
    const granularity = getParam(options, paramDefs, 'granularity') as number;

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const wall = cell * wallRatio;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x0 = col * cell + ox;
        const y0 = row * cell + oy;
        const x1 = x0 + cell;
        const y1 = y0 + cell;
        const ix0 = x0 + wall;
        const iy0 = y0 + wall;
        const ix1 = x1 - wall;
        const iy1 = y1 - wall;

        const base = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

        if (x1 < 0 || x0 > width || y1 < 0 || y0 > height) continue;

        // Sunken: top/left walls are in shadow (dark), bottom/right are lit.
        const shadow = darken(base, 0.5);
        const lit = lighten(base, 0.38);
        const floor = darken(base, 0.8);

        // top inner wall (shadow)
        ctx.fillStyle = shadow;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y0);
        ctx.lineTo(ix1, iy0);
        ctx.lineTo(ix0, iy0);
        ctx.closePath();
        ctx.fill();

        // left inner wall (shadow)
        ctx.fillStyle = shadow;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(ix0, iy0);
        ctx.lineTo(ix0, iy1);
        ctx.lineTo(x0, y1);
        ctx.closePath();
        ctx.fill();

        // bottom inner wall (lit)
        ctx.fillStyle = lit;
        ctx.beginPath();
        ctx.moveTo(x0, y1);
        ctx.lineTo(ix0, iy1);
        ctx.lineTo(ix1, iy1);
        ctx.lineTo(x1, y1);
        ctx.closePath();
        ctx.fill();

        // right inner wall (lit)
        ctx.fillStyle = lit;
        ctx.beginPath();
        ctx.moveTo(x1, y0);
        ctx.lineTo(x1, y1);
        ctx.lineTo(ix1, iy1);
        ctx.lineTo(ix1, iy0);
        ctx.closePath();
        ctx.fill();

        // sunken floor
        ctx.fillStyle = floor;
        ctx.fillRect(ix0, iy0, ix1 - ix0, iy1 - iy0);
      }
    }
  },
};
