import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 4,
    max: 20,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'bevelRatio',
    label: 'Bevel Width',
    min: 0.08,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.18,
  },
  granularityParam(),
];

/**
 * Beveled Button Tiles — a grid of raised square buttons, each drawn as four
 * trapezoid bevels (light top/left, dark bottom/right) framing a flat face.
 * The lighting implies each tile is extruded toward the viewer like an old GUI
 * push-button. A small fraction of tiles are "pressed" (inverted bevels).
 */
// scheme-mode: semantic — bg + per-tile color from fg pool, beveled edges
export const beveledButtonTiles: PatternGenerator = {
  name: 'beveled-button-tiles',
  displayName: 'Beveled Button Tiles',
  description: 'Grid of raised push-button tiles with light/dark trapezoid bevels; some appear pressed-in',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions') as number;
    const bevelRatio = getParam(options, paramDefs, 'bevelRatio') as number;
    const granularity = getParam(options, paramDefs, 'granularity') as number;

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const bevel = cell * bevelRatio;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x0 = col * cell + ox;
        const y0 = row * cell + oy;
        const x1 = x0 + cell;
        const y1 = y0 + cell;
        const ix0 = x0 + bevel;
        const iy0 = y0 + bevel;
        const ix1 = x1 - bevel;
        const iy1 = y1 - bevel;

        const base = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
        const pressed = rand() < 0.18;

        if (x1 < 0 || x0 > width || y1 < 0 || y0 > height) continue;

        const light = lighten(base, 0.4);
        const dark = darken(base, 0.5);
        const topCol = pressed ? dark : light;
        const botCol = pressed ? light : dark;

        // top bevel
        ctx.fillStyle = topCol;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y0);
        ctx.lineTo(ix1, iy0);
        ctx.lineTo(ix0, iy0);
        ctx.closePath();
        ctx.fill();

        // left bevel
        ctx.fillStyle = topCol;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(ix0, iy0);
        ctx.lineTo(ix0, iy1);
        ctx.lineTo(x0, y1);
        ctx.closePath();
        ctx.fill();

        // bottom bevel
        ctx.fillStyle = botCol;
        ctx.beginPath();
        ctx.moveTo(x0, y1);
        ctx.lineTo(ix0, iy1);
        ctx.lineTo(ix1, iy1);
        ctx.lineTo(x1, y1);
        ctx.closePath();
        ctx.fill();

        // right bevel
        ctx.fillStyle = botCol;
        ctx.beginPath();
        ctx.moveTo(x1, y0);
        ctx.lineTo(x1, y1);
        ctx.lineTo(ix1, iy1);
        ctx.lineTo(ix1, iy0);
        ctx.closePath();
        ctx.fill();

        // flat face
        ctx.fillStyle = base;
        ctx.fillRect(ix0, iy0, ix1 - ix0, iy1 - iy0);
      }
    }
  },
};
