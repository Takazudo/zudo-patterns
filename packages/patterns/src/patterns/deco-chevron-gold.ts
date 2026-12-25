import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'thickness',
    label: 'Band Thickness',
    type: 'slider',
    min: 0.3,
    max: 0.95,
    step: 0.01,
    defaultValue: 0.6,
  },
  {
    key: 'accentWidth',
    label: 'Accent Line Width',
    type: 'slider',
    min: 0,
    max: 4,
    step: 0.1,
    defaultValue: 1.5,
  },
  colorOffsetParam(),
];

const BASE_ROW = 56;

/**
 * deco-chevron-gold — bold tapered chevrons with thin accent lines.
 * Each row is a bold V-band in a cycling palette colour, separated from its
 * neighbour by a thin accent chevron line — a luxe Art-Deco zigzag.
 */
// scheme-mode: semantic — bg from palette[0]; bold chevrons + accent lines from fg pool
export const decoChevronGold: PatternGenerator = {
  name: 'deco-chevron-gold',
  displayName: 'Deco Chevron Gold',
  description: 'Bold tapered Art-Deco chevrons separated by thin accent lines',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rowH = Math.max(8, BASE_ROW * granularity);
    const thickness = getParam(options, paramDefs, 'thickness');
    const accentWidth = getParam(options, paramDefs, 'accentWidth');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    // Unconditional rand() draw for stable PRNG advance.
    const baseShift = Math.floor(rand() * fgColors.length);

    const amp = rowH * 0.9; // chevron vertical amplitude
    const midX = width / 2;
    const bandH = rowH * thickness;

    const rows = Math.ceil((height + amp) / rowH) + 4;
    ctx.lineCap = 'butt';

    // Anchor row grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, rowH);

    for (let row = -3; row < rows; row++) {
      const yTop = row * rowH + oy;
      if (yTop > height + amp || yTop + bandH + amp < 0) continue;
      const ci = wrapIndex(row + colorOffset + baseShift, fgColors.length);
      // Bold V band: parallelogram-like chevron between yTop and yTop+bandH.
      ctx.fillStyle = fgColors[ci];
      ctx.beginPath();
      // Top edge points up at the centre.
      ctx.moveTo(0, yTop);
      ctx.lineTo(midX, yTop - amp);
      ctx.lineTo(width, yTop);
      // Bottom edge follows the same V offset by bandH.
      ctx.lineTo(width, yTop + bandH);
      ctx.lineTo(midX, yTop + bandH - amp);
      ctx.lineTo(0, yTop + bandH);
      ctx.closePath();
      ctx.fill();

      // Thin accent chevron line riding the top edge.
      if (accentWidth > 0) {
        const accentCi = wrapIndex(row + colorOffset + baseShift + 3, fgColors.length);
        ctx.strokeStyle = fgColors[accentCi];
        ctx.lineWidth = accentWidth;
        ctx.beginPath();
        ctx.moveTo(0, yTop - accentWidth);
        ctx.lineTo(midX, yTop - amp - accentWidth);
        ctx.lineTo(width, yTop - accentWidth);
        ctx.stroke();
      }
    }
  },
};
