import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Granularity (B-type): scales the ogee tile size (width + height together).
  granularityParam(),
  // [rng-choice] Palette rotation offset for the alternating tile colors.
  colorOffsetParam(),
  {
    // [hardcoded-const] Tile aspect = height / width (was 1.25 — a tall onion dome).
    key: 'aspectRatio',
    label: 'Dome Height',
    type: 'slider',
    min: 0.8,
    max: 2,
    step: 0.05,
    defaultValue: 1.25,
  },
  {
    // [hardcoded-const] Shoulder width of the S-curve as a fraction of half-width
    // (was 0.55). Lower = a pinched, sharp point; higher = a fat, bulbous dome.
    key: 'shoulder',
    label: 'Shoulder',
    type: 'slider',
    min: 0.25,
    max: 0.85,
    step: 0.05,
    defaultValue: 0.55,
    advanced: true,
  },
];

const BASE_WIDTH = 56;

/**
 * Ogee — the classic onion-dome / pointed-arch ornamental lattice. Each tile is
 * a four-sided ogival cell whose edges are mirrored S-curves (cubic beziers)
 * meeting at sharp top and bottom points. Tiles brick-offset by half a cell so
 * the pointed domes nest, drawn in two alternating colours like Moorish tilework.
 */
// scheme-mode: semantic — bg from palette[0]; ogee tiles alternate the fg pool
export const ogee: PatternGenerator = {
  name: 'ogee',
  displayName: 'Ogee',
  description: 'Interlocking onion-dome S-curve cells nested in a two-colour ornamental lattice',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tileW = Math.max(14, BASE_WIDTH * granularity);
    const aspectRatio = getParam(options, paramDefs, 'aspectRatio');
    const tileH = tileW * aspectRatio;
    const shoulder = getParam(options, paramDefs, 'shoulder');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    // Anchor the brick grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, tileW);
    const { oy } = centeredGridOrigin(width, height, tileH);

    const halfW = tileW / 2;
    const sx = halfW * shoulder;

    // Draw one ogival cell centred horizontally at (cx) spanning [top, top+tileH].
    // The cell has a sharp point at top and bottom; the left/right edges are
    // mirrored S-curves so adjacent cells in the row above/below interlock.
    const drawCell = (cx: number, top: number): void => {
      const bottom = top + tileH;
      const midY = top + tileH / 2;
      ctx.beginPath();
      ctx.moveTo(cx, top);
      // Right edge: top point -> outward shoulder -> bottom point, an S-curve.
      ctx.bezierCurveTo(cx + sx, top, cx + halfW, midY - tileH * 0.18, cx + halfW, midY);
      ctx.bezierCurveTo(cx + halfW, midY + tileH * 0.18, cx + sx, bottom, cx, bottom);
      // Left edge: mirror back up to the top point.
      ctx.bezierCurveTo(cx - sx, bottom, cx - halfW, midY + tileH * 0.18, cx - halfW, midY);
      ctx.bezierCurveTo(cx - halfW, midY - tileH * 0.18, cx - sx, top, cx, top);
      ctx.closePath();
      ctx.fill();
    };

    const rows = Math.ceil(height / tileH) + 4;
    const cols = Math.ceil(width / tileW) + 4;

    for (let row = -2; row < rows; row++) {
      const top = row * tileH + oy;
      // Alternate rows shift half a tile so the pointed domes nest between cells.
      const xShift = (row & 1) ? halfW : 0;
      for (let col = -2; col < cols; col++) {
        const cx = col * tileW + ox + xShift;
        if (cx + halfW < 0 || cx - halfW > width) continue;
        // Two-colour check based on cell parity so neighbours alternate.
        const colorIdx = wrapIndex(row + col + colorOffset, fgColors.length);
        ctx.fillStyle = fgColors[(row + col) & 1 ? colorIdx : wrapIndex(colorIdx + 1, fgColors.length)];
        drawCell(cx, top);
      }
    }
  },
};
