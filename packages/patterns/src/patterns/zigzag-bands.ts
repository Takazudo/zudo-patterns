import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'bandCount',
    label: 'Band Count',
    type: 'slider',
    min: 2,
    max: 20,
    step: 1,
    defaultValue: 6,
  },
  {
    key: 'colorCount',
    label: 'Color Count',
    type: 'slider',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 2,
  },
  {
    // Rotates which shuffled fg color starts the band color cycle (rng-choice).
    key: 'colorOffset',
    label: 'Color Offset',
    type: 'select',
    options: [
      { value: 0, label: '0' },
      { value: 1, label: '1' },
      { value: 2, label: '2' },
      { value: 3, label: '3' },
      { value: 4, label: '4' },
      { value: 5, label: '5' },
      { value: 6, label: '6' },
    ],
    defaultValue: 0,
    advanced: true,
  },
  {
    // Zigzag amplitude as a fraction of band height (hardcoded-const 0.5).
    key: 'amplitude',
    label: 'Amplitude',
    type: 'slider',
    min: 0.1,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
  {
    // Zigzag period as a multiple of band height (hardcoded-const 2).
    key: 'period',
    label: 'Period',
    type: 'slider',
    min: 0.5,
    max: 5,
    step: 0.1,
    defaultValue: 2,
    advanced: true,
  },
];

/**
 * Filled alternating zigzag bands — sharp flat-color regions separated by
 * a V-shaped boundary. No gradients; deliberately distinct from chevron which
 * uses smooth row-to-row gradient transitions.
 */
// scheme-mode: semantic
export const zigzagBands: PatternGenerator = {
  name: 'zigzag-bands',
  displayName: 'Zigzag Bands',
  description: 'Alternating flat-color zigzag bands with sharp edges (no gradients)',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandCount = getParam(options, paramDefs, 'bandCount');
    const colorCount = Math.min(getParam(options, paramDefs, 'colorCount'), fgColors.length);
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const bandHeight = (Math.max(width, height) / bandCount) / granularity;
    // Zigzag amplitude = fraction of band height
    const amplitude = bandHeight * getParam(options, paramDefs, 'amplitude');
    // Period is a multiple of band height
    const period = bandHeight * getParam(options, paramDefs, 'period');

    // Anchor the zigzag band phase about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, bandHeight);
    const totalRows = Math.ceil(height / bandHeight) + 4;

    for (let row = -2; row < totalRows; row++) {
      const colorIdx = wrapIndex(row + colorOffset, colorCount);
      ctx.fillStyle = fgColors[colorIdx % fgColors.length];

      // Build a filled polygon for this band using the zigzag boundary
      ctx.beginPath();

      const topY = row * bandHeight + oy;
      const bottomY = (row + 1) * bandHeight + oy;

      // Top boundary: zigzag edge
      const startX = -period;
      const endX = width + period;

      ctx.moveTo(startX, topY);
      let x = startX + period / 2;
      let goingDown = (row % 2 === 0);
      while (x <= endX + period / 2) {
        const y = topY + (goingDown ? amplitude : -amplitude);
        ctx.lineTo(x, y);
        x += period / 2;
        goingDown = !goingDown;
      }

      // Right side down to bottom
      ctx.lineTo(endX + period, bottomY);

      // Bottom boundary: zigzag edge (same phase as top, just shifted down)
      x = endX + period / 2;
      goingDown = !((row % 2 === 0));
      while (x >= startX - period / 2) {
        const y = bottomY + (goingDown ? amplitude : -amplitude);
        ctx.lineTo(x, y);
        x -= period / 2;
        goingDown = !goingDown;
      }

      ctx.lineTo(startX, bottomY);
      ctx.closePath();
      ctx.fill();
    }

    void bg;
  },
};
