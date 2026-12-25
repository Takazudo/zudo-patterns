import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'diamondSize',
    label: 'Diamond Size',
    type: 'slider',
    min: 6,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  {
    // Stroke weight of the diamond outlines / hooks as a fraction of cell.
    key: 'strokeWeight',
    label: 'Outline Weight',
    type: 'slider',
    min: 0.04,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.1,
    advanced: true,
  },
  {
    // Length of the horn / hook spurs on each diamond corner, as a fraction.
    key: 'hookLength',
    label: 'Hook Length',
    type: 'slider',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.28,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Berber diamonds — Amazigh / Berber rug. Stacked rows of outlined diamonds,
 * each sprouting hook / horn spurs from its corners, drawn on a dark ground.
 * Rows offset by half a diamond so the lozenges tessellate edge to edge.
 */
// scheme-mode: semantic — ground from bg, diamonds + hooks from fg pool
export const berberDiamonds: PatternGenerator = {
  name: 'berber-diamonds',
  displayName: 'Berber Diamonds',
  description: 'Columns of stacked diamonds with little hooks and horns jutting from their corners, evoking the woven motifs of a Berber rug.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCell = Math.max(width, height) / getParam(options, paramDefs, 'diamondSize');
    const dw = Math.max(8, baseCell / granularity); // diamond width
    const dh = dw; // square lozenge cell
    const strokeWeight = getParam(options, paramDefs, 'strokeWeight');
    const hookLength = getParam(options, paramDefs, 'hookLength');

    const cols = Math.ceil(width / dw) + 4;
    const rows = Math.ceil(height / (dh / 2)) + 4;
    const { ox } = centeredGridOrigin(width, height, dw);
    const { oy } = centeredGridOrigin(width, height, dh / 2);

    const pick = (i: number): string => fgColors[wrapIndex(i, fgColors.length)];

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(1, dw * strokeWeight);

    const hl = dw * 0.5 * hookLength;

    for (let r = -2; r < rows; r++) {
      // each lozenge row is offset by half-width on odd rows
      const offset = r % 2 === 0 ? 0 : dw / 2;
      for (let c = -2; c < cols; c++) {
        const cx = c * dw + offset + dw / 2 + ox;
        const cy = r * (dh / 2) + dh / 2 + oy;
        const filled = rand() < 0.45;
        const colSel = Math.floor(rand() * fgColors.length);
        if (cx < -dw || cx > width + dw || cy < -dh || cy > height + dh) continue;

        const hw = dw / 2;
        const hh = dh / 2;
        const col = pick(colSel + r);
        ctx.strokeStyle = col;
        ctx.fillStyle = col;

        // diamond
        ctx.beginPath();
        ctx.moveTo(cx, cy - hh);
        ctx.lineTo(cx + hw, cy);
        ctx.lineTo(cx, cy + hh);
        ctx.lineTo(cx - hw, cy);
        ctx.closePath();
        if (filled) ctx.fill();
        else ctx.stroke();

        // hooks / horns sprouting from the four tips
        if (hl > 0.5) {
          ctx.strokeStyle = pick(colSel + 3);
          ctx.beginPath();
          ctx.moveTo(cx, cy - hh);
          ctx.lineTo(cx + hl, cy - hh + hl);
          ctx.moveTo(cx, cy - hh);
          ctx.lineTo(cx - hl, cy - hh + hl);
          ctx.moveTo(cx, cy + hh);
          ctx.lineTo(cx + hl, cy + hh - hl);
          ctx.moveTo(cx, cy + hh);
          ctx.lineTo(cx - hl, cy + hh - hl);
          ctx.stroke();
        }
      }
    }
  },
};
