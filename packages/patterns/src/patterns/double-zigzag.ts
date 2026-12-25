import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'pairCount',
    label: 'Pair Count',
    type: 'slider',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 5,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 1,
    max: 6,
    step: 0.5,
    defaultValue: 1.5,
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
    // Rotates which shuffled fg color starts the per-pair color cycle (rng-choice).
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
    // Peak height of the zigzag as a fraction of pairSpacing (hardcoded-const).
    key: 'amplitude',
    label: 'Amplitude',
    type: 'slider',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.35,
    advanced: true,
  },
  {
    // Horizontal wavelength as a multiple of pairSpacing (hardcoded-const).
    key: 'period',
    label: 'Period',
    type: 'slider',
    min: 0.5,
    max: 4,
    step: 0.1,
    defaultValue: 1.8,
    advanced: true,
  },
  {
    // Gap between the two rails of a pair as a fraction of pairSpacing (hardcoded-const).
    key: 'gap',
    label: 'Rail Gap',
    type: 'slider',
    min: 0.05,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.18,
    advanced: true,
  },
];

/**
 * Double zigzag — paired offset zigzag lines, like two parallel rails following
 * the same zigzag path with a fixed gap between them. Each pair uses two colors.
 */
// scheme-mode: semantic
export const doubleZigzag: PatternGenerator = {
  name: 'double-zigzag',
  displayName: 'Double Zigzag',
  description: 'Paired parallel zigzag lines offset from each other like train tracks',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const pairCount = getParam(options, paramDefs, 'pairCount');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const colorCount = Math.min(getParam(options, paramDefs, 'colorCount'), fgColors.length);
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const pairSpacing = (Math.max(width, height) / pairCount) / granularity;
    const amplitude = pairSpacing * getParam(options, paramDefs, 'amplitude');
    const period = pairSpacing * getParam(options, paramDefs, 'period');
    // Gap between the two lines in a pair
    const gap = pairSpacing * getParam(options, paramDefs, 'gap');

    // Anchor the double-zigzag pair phase about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, pairSpacing);
    ctx.lineWidth = lineWidth;
    ctx.lineJoin = 'miter';

    const totalPairs = Math.ceil(height / pairSpacing) + 4;

    for (let pair = -2; pair < totalPairs; pair++) {
      const cy = pair * pairSpacing + oy;
      const colorIdx = wrapIndex(pair + colorOffset, colorCount);
      const color1 = fgColors[colorIdx % fgColors.length];
      const color2 = fgColors[(colorIdx + 1) % fgColors.length];

      // Draw two parallel lines: one above center, one below center
      for (let lineIdx = 0; lineIdx < 2; lineIdx++) {
        const offset = lineIdx === 0 ? -gap : gap;
        ctx.strokeStyle = lineIdx === 0 ? color1 : color2;
        ctx.beginPath();

        const startX = -period * 2;
        const endX = width + period * 2;
        let x = startX;
        let goingUp = true;
        ctx.moveTo(x, cy + offset);
        x += period / 2;
        while (x <= endX) {
          const y = cy + offset + (goingUp ? -amplitude : amplitude);
          ctx.lineTo(x, y);
          x += period / 2;
          goingUp = !goingUp;
        }
        ctx.stroke();
      }
    }

    void bg;
  },
};
