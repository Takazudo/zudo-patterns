import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'colWidth',
    label: 'Column Width',
    type: 'slider',
    min: 2,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  {
    key: 'stepHeight',
    label: 'Step Height',
    type: 'slider',
    min: 2,
    max: 16,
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
    defaultValue: 4,
  },
  {
    // Rotates which color starts the stacked-step cycle (rng-choice).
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
    // Wave amplitude in step units — how many steps the wave shifts per column (rng-scalar).
    key: 'waveAmplitude',
    label: 'Wave Amplitude',
    type: 'slider',
    min: 2,
    max: 4,
    step: 1,
    defaultValue: 2,
    advanced: true,
  },
  {
    // Wave period in columns — how many columns for one full cycle (rng-scalar).
    key: 'wavePeriod',
    label: 'Wave Period',
    type: 'slider',
    min: 4,
    max: 9,
    step: 1,
    defaultValue: 4,
    advanced: true,
  },
];

/**
 * Flame stitch (bargello) — vertical columns of stacked color steps that shift
 * up/down in a wave pattern, creating the classic Hungarian needlework flame
 * effect. Each column is offset vertically from its neighbor, forming pointed
 * flame-like peaks. Deliberately vertical/columnar to contrast with chevron's
 * horizontal gradient bands.
 */
// scheme-mode: semantic
export const flameStitch: PatternGenerator = {
  name: 'flame-stitch',
  displayName: 'Flame Stitch',
  description: 'Bargello flame stitch — vertical stepped columns shifting in a wave for a Hungarian needlework effect',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const colWidth = Math.max(1, getParam(options, paramDefs, 'colWidth') / granularity);
    const stepHeight = Math.max(1, getParam(options, paramDefs, 'stepHeight') / granularity);
    const colorCount = Math.min(getParam(options, paramDefs, 'colorCount'), fgColors.length);
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    // Wave amplitude in step units — how many steps the wave shifts per column
    const waveAmplitude = Math.round(getParam(options, paramDefs, 'waveAmplitude')); // 2–4 steps
    // The wave period in columns — how many columns for one full sine cycle
    const wavePeriod = Math.round(getParam(options, paramDefs, 'wavePeriod')); // 4–9 columns

    const totalCols = Math.ceil(width / colWidth) + 4;
    // Rows to cover: add extra above and below for the wave offset
    const extraRows = waveAmplitude + 4;
    const totalRows = Math.ceil(height / stepHeight) + extraRows * 2;

    // Anchor both axes about the canvas center — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, colWidth);
    const { oy } = centeredGridOrigin(width, height, stepHeight);

    for (let col = -2; col < totalCols; col++) {
      const cx = col * colWidth + ox;

      // Compute vertical offset for this column using a wave pattern
      // Triangle wave: peak at 0, trough at wavePeriod/2
      const wavePhase = wrapIndex(col, wavePeriod);
      // Triangle wave 0..1
      const t = wavePhase / wavePeriod;
      const triangleT = t < 0.5 ? t * 2 : (1 - t) * 2;
      const colShift = Math.round(triangleT * waveAmplitude * 2 - waveAmplitude);

      // Draw stacked step rectangles for this column
      for (let row = -extraRows; row < totalRows; row++) {
        const shiftedRow = row + colShift;
        const colorIdx = wrapIndex(shiftedRow + colorOffset, colorCount);
        ctx.fillStyle = fgColors[colorIdx % fgColors.length];

        const ry = row * stepHeight + oy;
        ctx.fillRect(cx, ry, colWidth + 1, stepHeight + 1);
      }
    }

    void bg;
  },
};
