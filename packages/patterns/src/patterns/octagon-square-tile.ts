import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, darken, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'cornerCut',
    label: 'Octagon Corner Cut',
    min: 0.12,
    max: 0.42,
    step: 0.02,
    defaultValue: 0.29,
  },
  {
    type: 'slider',
    key: 'groutWidth',
    label: 'Grout Width',
    min: 0,
    max: 6,
    step: 0.5,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'tintVariation',
    label: 'Tile Tint Variation',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.16,
  },
];

/**
 * Octagon-and-square tile mosaic — the time-honoured "octagon dot" floor where
 * large octagonal tiles butt against one another, leaving small square tiles
 * tucked into every four-way intersection (a distinct accent colour). Grout
 * lines separate every piece and a per-tile glaze tint keeps the field from
 * looking machine-flat.
 */
// scheme-mode: semantic — bg = grout, fgColors = octagon glazes + square accent
export const octagonSquareTile: PatternGenerator = {
  name: 'octagon-square-tile',
  displayName: 'Octagon & Square Tile',
  description: 'Octagonal floor tiles with small square inserts at intersections, grout lines, and glaze tint',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cornerCut = getParam(options, paramDefs, 'cornerCut');
    const groutWidth = getParam(options, paramDefs, 'groutWidth');
    const tintVariation = getParam(options, paramDefs, 'tintVariation');

    const cell = Math.max(12, width / 7 / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const inset = groutWidth / 2;
    const cut = cell * cornerCut; // corner-cut depth that turns a square into an octagon
    // Square inserts use a distinct accent glaze near the end of the pool.
    const squareColor = fgColors[fgColors.length - 1];

    // Octagons first.
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        // unconditional rand() — per-tile glaze tint, keeps PRNG stable
        const tint = rand();
        if (x > width + cell || y > height + cell || x < -cell || y < -cell) {
          continue;
        }

        const base = fgColors[Math.floor(tint * (fgColors.length - 1)) % fgColors.length];
        ctx.fillStyle = darken(base, (tint - 0.5) * tintVariation);

        const x0 = x + inset;
        const y0 = y + inset;
        const x1 = x + cell - inset;
        const y1 = y + cell - inset;

        ctx.beginPath();
        ctx.moveTo(x0 + cut, y0);
        ctx.lineTo(x1 - cut, y0);
        ctx.lineTo(x1, y0 + cut);
        ctx.lineTo(x1, y1 - cut);
        ctx.lineTo(x1 - cut, y1);
        ctx.lineTo(x0 + cut, y1);
        ctx.lineTo(x0, y1 - cut);
        ctx.lineTo(x0, y0 + cut);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Square inserts sit at the shared corners of four octagons.
    const sqHalf = cut - inset;
    if (sqHalf > 0) {
      for (let row = -2; row < rows; row++) {
        for (let col = -2; col < cols; col++) {
          const sx = col * cell + ox;
          const sy = row * cell + oy;
          // unconditional rand() — per-insert tint
          const tint = rand();
          if (sx > width + cell || sy > height + cell || sx < -cell || sy < -cell) {
            continue;
          }
          ctx.fillStyle = darken(squareColor, (tint - 0.5) * tintVariation);
          ctx.beginPath();
          ctx.moveTo(sx, sy - sqHalf);
          ctx.lineTo(sx + sqHalf, sy);
          ctx.lineTo(sx, sy + sqHalf);
          ctx.lineTo(sx - sqHalf, sy);
          ctx.closePath();
          ctx.fill();
        }
      }
    } else {
      // Keep PRNG draw count stable even when inserts are too small to draw.
      for (let row = -2; row < rows; row++) {
        for (let col = -2; col < cols; col++) {
          rand();
        }
      }
    }
  },
};
