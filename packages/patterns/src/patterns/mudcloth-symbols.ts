import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'bandHeight',
    label: 'Band Height',
    type: 'slider',
    min: 6,
    max: 26,
    step: 1,
    defaultValue: 13,
  },
  {
    key: 'strokeWeight',
    label: 'Hatch Weight',
    type: 'slider',
    min: 0.06,
    max: 0.3,
    step: 0.02,
    defaultValue: 0.16,
    advanced: true,
  },
  {
    // [hardcoded-const] Number of symbol types in the random band pool (X, tick,
    // dot, chevron, diamond). Lower = single repeating motif per layout.
    key: 'symbolVariety',
    label: 'Symbol Variety',
    type: 'slider',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 5,
  },
  // [rng-choice] fg palette rotation — shifts which hatch color is drawn per band.
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Mudcloth symbols — Malian bogolan bands. Horizontal bands separated by rule
 * lines, each band filled with a repeated hatch symbol (X's, ticks, dots,
 * chevrons) painted in negative space on a dark earthen ground.
 */
// scheme-mode: semantic — dark ground from bg, repeated hatch symbols from fg pool
export const mudclothSymbols: PatternGenerator = {
  name: 'mudcloth-symbols',
  displayName: 'Mudcloth Symbols',
  description: 'Bogolan mudcloth bands of repeated hatch symbols on a dark ground',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseBand = Math.max(width, height) / getParam(options, paramDefs, 'bandHeight');
    const band = Math.max(6, baseBand / granularity);
    const strokeWeight = getParam(options, paramDefs, 'strokeWeight');
    const symbolVariety = Math.max(1, Math.round(getParam(options, paramDefs, 'symbolVariety')));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const rows = Math.ceil(height / band) + 4;
    const cellW = band; // symbol cell roughly square
    const cols = Math.ceil(width / cellW) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, band);

    const pick = (i: number): string => fgColors[wrapIndex(i, fgColors.length)];

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(1, band * strokeWeight);

    for (let r = -2; r < rows; r++) {
      const y = r * band + oy;
      // per-band symbol type + color, consumed unconditionally
      const sym = Math.floor(rand() * symbolVariety);
      const colSel = Math.floor(rand() * fgColors.length);
      const col = pick(colSel + colorOffset + r);
      if (y < -band || y > height + band) continue;

      ctx.strokeStyle = col;
      ctx.fillStyle = col;

      // top + bottom rule lines bounding the band
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.moveTo(0, y + band);
      ctx.lineTo(width, y + band);
      ctx.stroke();

      const my = y + band / 2;
      const h = band * 0.3;
      for (let c = -2; c < cols; c++) {
        const cx = c * cellW + cellW / 2 + ox;
        if (cx < -cellW || cx > width + cellW) continue;
        switch (sym) {
          case 0: // X marks
            ctx.beginPath();
            ctx.moveTo(cx - h, my - h);
            ctx.lineTo(cx + h, my + h);
            ctx.moveTo(cx + h, my - h);
            ctx.lineTo(cx - h, my + h);
            ctx.stroke();
            break;
          case 1: // vertical ticks
            ctx.beginPath();
            ctx.moveTo(cx, my - h);
            ctx.lineTo(cx, my + h);
            ctx.stroke();
            break;
          case 2: // dots
            ctx.beginPath();
            ctx.arc(cx, my, Math.max(1, h * 0.4), 0, Math.PI * 2);
            ctx.fill();
            break;
          case 3: // up chevrons
            ctx.beginPath();
            ctx.moveTo(cx - h, my + h);
            ctx.lineTo(cx, my - h);
            ctx.lineTo(cx + h, my + h);
            ctx.stroke();
            break;
          default: // diamonds
            ctx.beginPath();
            ctx.moveTo(cx, my - h);
            ctx.lineTo(cx + h, my);
            ctx.lineTo(cx, my + h);
            ctx.lineTo(cx - h, my);
            ctx.closePath();
            ctx.stroke();
            break;
        }
      }
    }
  },
};
