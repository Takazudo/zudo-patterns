import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'glyphDivisions',
    label: 'Glyph Divisions',
    min: 5,
    max: 22,
    step: 1,
    defaultValue: 12,
  },
  {
    // Stroke weight of the tattoo marks relative to the cell.
    type: 'slider',
    key: 'stroke',
    label: 'Mark Weight',
    min: 0.04,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.1,
  },
  {
    // Fraction of cells left blank field (Amazigh tattoos are sparse on bare skin).
    type: 'slider',
    key: 'sparseness',
    label: 'Blank Field',
    min: 0,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.25,
  },
  granularityParam(),
];

/**
 * berber-tattoo-glyphs — Amazigh (Berber) tattoo / Tifinagh-like marks scattered on a
 * grid: each cell holds one of a small alphabet of glyphs — cross, chevron, diamond,
 * vertical bar, X, or dotted column — stroked in a palette color over a bare field.
 */
// scheme-mode: semantic — bg + all fgColors from palette
export const berberTattooGlyphs: PatternGenerator = {
  name: 'berber-tattoo-glyphs',
  displayName: 'Berber Tattoo Glyphs',
  description: 'Sparse grid of Amazigh tattoo marks: crosses, chevrons, diamonds and bars',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = getParam(options, paramDefs, 'glyphDivisions');
    const stroke = getParam(options, paramDefs, 'stroke');
    const sparseness = getParam(options, paramDefs, 'sparseness');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / divisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const lw = Math.max(1, cell * stroke);
    const m = cell * 0.22; // inner margin

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        const blankRoll = rand();
        const glyph = Math.floor(rand() * 6);
        const colIdx = Math.floor(rand() * fgColors.length);

        if (blankRoll < sparseness) continue;

        ctx.strokeStyle = fgColors[colIdx % fgColors.length];
        ctx.fillStyle = fgColors[colIdx % fgColors.length];
        ctx.lineWidth = lw;
        ctx.lineCap = 'round';

        const x0 = x + m;
        const y0 = y + m;
        const x1 = x + cell - m;
        const y1 = y + cell - m;
        const cxv = x + cell / 2;
        const cyv = y + cell / 2;

        ctx.beginPath();
        switch (glyph) {
          case 0: // cross
            ctx.moveTo(cxv, y0);
            ctx.lineTo(cxv, y1);
            ctx.moveTo(x0, cyv);
            ctx.lineTo(x1, cyv);
            ctx.stroke();
            break;
          case 1: // chevron
            ctx.moveTo(x0, y1);
            ctx.lineTo(cxv, y0);
            ctx.lineTo(x1, y1);
            ctx.stroke();
            break;
          case 2: // diamond outline
            ctx.moveTo(cxv, y0);
            ctx.lineTo(x1, cyv);
            ctx.lineTo(cxv, y1);
            ctx.lineTo(x0, cyv);
            ctx.closePath();
            ctx.stroke();
            break;
          case 3: // vertical bar
            ctx.moveTo(cxv, y0);
            ctx.lineTo(cxv, y1);
            ctx.stroke();
            break;
          case 4: // X
            ctx.moveTo(x0, y0);
            ctx.lineTo(x1, y1);
            ctx.moveTo(x1, y0);
            ctx.lineTo(x0, y1);
            ctx.stroke();
            break;
          default: {
            // dotted column
            const dots = 3;
            for (let d = 0; d < dots; d++) {
              const dy = y0 + ((y1 - y0) * d) / (dots - 1);
              ctx.beginPath();
              ctx.arc(cxv, dy, lw, 0, Math.PI * 2);
              ctx.fill();
            }
            break;
          }
        }
      }
    }
  },
};
