import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'colCount',
    label: 'Column Count',
    type: 'slider',
    min: 2,
    max: 30,
    step: 1,
    defaultValue: 10,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 2,
  },
  {
    key: 'colorCount',
    label: 'Color Count',
    type: 'slider',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 3,
  },
  {
    // Rotates which shuffled fg color starts the column color cycle (rng-choice).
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
    // Horizontal swing as a fraction of colSpacing (hardcoded-const 0.45).
    key: 'amplitude',
    label: 'Amplitude',
    type: 'slider',
    min: 0.1,
    max: 1.0,
    step: 0.01,
    defaultValue: 0.45,
    advanced: true,
  },
  {
    // Vertical wavelength as a multiple of colSpacing (hardcoded-const 1.8).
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
    // Corner join style — miter gives sharp V-points, round softens them, bevel cuts them.
    key: 'lineJoin',
    label: 'Corner Style',
    type: 'select',
    options: [
      { value: 0, label: 'Miter' },
      { value: 1, label: 'Round' },
      { value: 2, label: 'Bevel' },
    ],
    defaultValue: 0,
    advanced: true,
  },
];

const LINE_JOIN_VALUES: CanvasLineJoin[] = ['miter', 'round', 'bevel'];

/**
 * Vertical-orientation zigzag — zigzag lines running top-to-bottom (columns)
 * rather than left-to-right rows. Orthogonal variation of zigzag-lines.
 */
// scheme-mode: semantic
export const zigzagVertical: PatternGenerator = {
  name: 'zigzag-vertical',
  displayName: 'Zigzag Vertical',
  description: 'Vertical zigzag lines running top-to-bottom across the canvas',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const colCount = getParam(options, paramDefs, 'colCount');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const colorCount = Math.min(getParam(options, paramDefs, 'colorCount'), fgColors.length);
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const lineJoinIdx = Math.round(getParam(options, paramDefs, 'lineJoin'));

    const colSpacing = (Math.max(width, height) / colCount) / granularity;
    const amplitude = colSpacing * getParam(options, paramDefs, 'amplitude');
    const period = colSpacing * getParam(options, paramDefs, 'period');

    // Anchor the vertical zigzag column phase about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, colSpacing);
    ctx.lineWidth = lineWidth;
    ctx.lineJoin = LINE_JOIN_VALUES[lineJoinIdx % LINE_JOIN_VALUES.length];

    const totalCols = Math.ceil(width / colSpacing) + 4;

    for (let col = -2; col < totalCols; col++) {
      const cx = col * colSpacing + ox;
      const colorIdx = wrapIndex(col + colorOffset, colorCount);
      ctx.strokeStyle = fgColors[colorIdx % fgColors.length];

      ctx.beginPath();
      const startY = -period;
      const endY = height + period;
      let y = startY;
      let goingRight = true;
      ctx.moveTo(cx, y);
      y += period / 2;
      while (y <= endY) {
        const x = cx + (goingRight ? amplitude : -amplitude);
        ctx.lineTo(x, y);
        y += period / 2;
        goingRight = !goingRight;
      }
      ctx.stroke();
    }

    void bg;
  },
};
