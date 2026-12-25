import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size',
    type: 'slider',
    min: 8,
    max: 30,
    step: 1,
    defaultValue: 14,
  },
  {
    key: 'strokeWeight',
    label: 'Carve Weight',
    type: 'slider',
    min: 0.05,
    max: 0.25,
    step: 0.01,
    defaultValue: 0.12,
    advanced: true,
  },
  {
    // [hardcoded-const] Number of Dogon glyph types in the random pool (figure,
    // ladder, zigzag, tally). Lower = repeating single motif; higher = more varied.
    key: 'glyphVariety',
    label: 'Glyph Variety',
    type: 'slider',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 4,
  },
  // [rng-choice] fg palette rotation — shifts which carve color is selected per cell.
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Dogon grid — Mali cliff-dwelling carving. A grid of angular stick-figures and
 * tick marks (people, ladders, zigzags, tally rows) scratched into a flat
 * ground, each cell selecting a seeded angular glyph.
 */
// scheme-mode: semantic — ground from bg, angular figures + ticks from fg pool
export const dogonGrid: PatternGenerator = {
  name: 'dogon-grid',
  displayName: 'Dogon Grid',
  description: 'Grid of angular Dogon-style figures and tally ticks on a flat ground',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const cell = Math.max(8, baseCell / granularity);
    const strokeWeight = getParam(options, paramDefs, 'strokeWeight');
    const glyphVariety = Math.max(1, Math.round(getParam(options, paramDefs, 'glyphVariety')));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const pick = (i: number): string => fgColors[wrapIndex(i, fgColors.length)];

    ctx.lineCap = 'round';
    ctx.lineJoin = 'miter';
    ctx.lineWidth = Math.max(1, cell * strokeWeight);

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const x = c * cell + ox;
        const y = r * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) {
          rand();
          rand();
          continue;
        }
        const g = Math.floor(rand() * glyphVariety);
        const colSel = Math.floor(rand() * fgColors.length);
        const col = pick(colSel + colorOffset + r * cols + c);
        ctx.strokeStyle = col;
        ctx.fillStyle = col;

        const ix = x + cell * 0.2;
        const iy = y + cell * 0.2;
        const s = cell * 0.6;

        switch (g) {
          case 0: { // angular stick figure (arms + legs)
            const hx = ix + s / 2;
            ctx.beginPath();
            ctx.moveTo(hx, iy);
            ctx.lineTo(hx, iy + s * 0.6);
            // arms
            ctx.moveTo(ix, iy + s * 0.2);
            ctx.lineTo(hx, iy + s * 0.35);
            ctx.lineTo(ix + s, iy + s * 0.2);
            // legs
            ctx.moveTo(hx, iy + s * 0.6);
            ctx.lineTo(ix, iy + s);
            ctx.moveTo(hx, iy + s * 0.6);
            ctx.lineTo(ix + s, iy + s);
            ctx.stroke();
            // head
            ctx.beginPath();
            ctx.arc(hx, iy - cell * 0.02, s * 0.12, 0, Math.PI * 2);
            ctx.fill();
            break;
          }
          case 1: { // ladder
            ctx.beginPath();
            ctx.moveTo(ix + s * 0.3, iy);
            ctx.lineTo(ix + s * 0.3, iy + s);
            ctx.moveTo(ix + s * 0.7, iy);
            ctx.lineTo(ix + s * 0.7, iy + s);
            ctx.stroke();
            const rungs = 4;
            for (let k = 0; k <= rungs; k++) {
              const yy = iy + (s * k) / rungs;
              ctx.beginPath();
              ctx.moveTo(ix + s * 0.3, yy);
              ctx.lineTo(ix + s * 0.7, yy);
              ctx.stroke();
            }
            break;
          }
          case 2: { // zigzag column
            ctx.beginPath();
            const steps = 5;
            for (let k = 0; k <= steps; k++) {
              const yy = iy + (s * k) / steps;
              const xx = ix + (k % 2 === 0 ? 0 : s);
              if (k === 0) ctx.moveTo(xx, yy);
              else ctx.lineTo(xx, yy);
            }
            ctx.stroke();
            break;
          }
          default: { // tally tick row
            const ticks = 4;
            for (let k = 0; k < ticks; k++) {
              const xx = ix + (s * (k + 0.5)) / ticks;
              ctx.beginPath();
              ctx.moveTo(xx, iy + s * 0.2);
              ctx.lineTo(xx, iy + s * 0.8);
              ctx.stroke();
            }
            break;
          }
        }
      }
    }
  },
};
