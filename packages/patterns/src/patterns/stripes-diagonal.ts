import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'angle',
    label: 'Angle',
    min: 0,
    max: 90,
    step: 1,
    defaultValue: 45,
  },
  colorOffsetParam(),
];

/**
 * Diagonal bands cycling through palette colors.
 * Rendered by rotating the canvas and drawing horizontal bands across
 * an oversized region, then restoring.
 *
 * colorOffset: rotates which shuffled fg color starts the band cycle (seed-varied).
 */
// scheme-mode: semantic
export const stripesDiagonal: PatternGenerator = {
  name: 'stripes-diagonal',
  displayName: 'Diagonal Stripes',
  description: 'Diagonal bands cycling through palette colors',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;

    const g = getParam(options, paramDefs, 'granularity');
    const angleDeg = getParam(options, paramDefs, 'angle');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const band = 20 / g;

    // Rotate canvas around its center to produce diagonal bands
    const cx = width / 2;
    const cy = height / 2;
    const diag = Math.sqrt(width * width + height * height);
    const halfDiag = diag / 2;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((angleDeg * Math.PI) / 180);

    // Anchor the stripe phase in the rotated frame so the band nearest the canvas
    // center stays fixed as granularity changes — see pattern-spec §"Granularity Root Point".
    // The rotated frame is a square of side diag; use oy from that virtual square.
    const { oy } = centeredGridOrigin(diag, diag, band);

    const rowCount = Math.ceil((halfDiag * 2) / band) + 4;
    const startY = -halfDiag - 2 * band + oy;

    for (let i = 0; i < rowCount; i++) {
      const idx = wrapIndex(i + colorOffset, fgColors.length);
      ctx.fillStyle = fgColors[idx];
      ctx.fillRect(-halfDiag - 2 * band, startY + i * band, diag + 4 * band, band);
    }

    ctx.restore();
  },
};
