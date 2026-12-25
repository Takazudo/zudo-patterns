import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rowCount',
    label: 'Row Count',
    min: 4,
    max: 26,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'apexCount',
    label: 'Apex Count',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'strokeWidth',
    label: 'Stroke Width',
    min: 0.12,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.28,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

/**
 * Herringbone Zigzag Break — chevron arms drawn as broken herringbone dashes.
 *
 * Each chevron arm is rendered as a single short stroked segment rather than a
 * continuous line, so neighbouring rows interlock like broken herringbone.
 */
// scheme-mode: semantic — bg + herringbone arm colors from fg pool
export const herringboneZigzagBreak: PatternGenerator = {
  name: 'herringbone-zigzag-break',
  displayName: 'Herringbone Zigzag Break',
  description: 'Broken chevron arms interlocking like herringbone dashes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rowCount = Math.round(getParam(options, paramDefs, 'rowCount'));
    const apexCount = Math.max(2, Math.round(getParam(options, paramDefs, 'apexCount')));
    const strokeWidthFrac = getParam(options, paramDefs, 'strokeWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const rowH = (height / rowCount) / granularity;
    const segW = width / apexCount;
    const amp = rowH * 0.42;

    const rows = Math.ceil(height / rowH) + 4;
    const startColor = Math.floor(rand() * fgColors.length);

    ctx.lineCap = 'butt';
    ctx.lineWidth = Math.max(1, rowH * strokeWidthFrac);

    for (let row = -2; row < rows; row++) {
      const cy = row * rowH + rowH / 2;
      ctx.strokeStyle = fgColors[wrapIndex(row + startColor, fgColors.length)];
      for (let a = -1; a <= apexCount; a++) {
        const xL = a * segW;
        const xMid = (a + 0.5) * segW;
        const xR = (a + 1) * segW;
        // Left arm of the V as a discrete broken segment.
        ctx.beginPath();
        ctx.moveTo(xL, cy + amp);
        ctx.lineTo(xMid, cy - amp);
        ctx.stroke();
        // Right arm as a separate broken segment (the "break").
        ctx.beginPath();
        ctx.moveTo(xMid, cy - amp);
        ctx.lineTo(xR, cy + amp);
        ctx.stroke();
      }
    }
  },
};
