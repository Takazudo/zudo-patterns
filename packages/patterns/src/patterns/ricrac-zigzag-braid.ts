import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Braid Scale (Granularity)' }),
  colorOffsetParam(),
  {
    // Thickness of the ric-rac trim as a fraction of row spacing.
    key: 'trimWeight',
    label: 'Trim Weight',
    type: 'slider',
    min: 0.1,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.3,
    advanced: true,
  },
  {
    // Number of zigzag peaks across the canvas width.
    key: 'peakCount',
    label: 'Zigzag Peaks',
    type: 'slider',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
    advanced: true,
  },
];

const BASE_ROW = 20;

/**
 * Ric-Rac Zigzag Braid — rows of the classic sewing ric-rac trim: thick
 * triangular-wave ribbons whose phase alternates row to row so peaks nest into
 * troughs, braiding into a dense rickrack band.
 */
// scheme-mode: semantic — bg from palette[0]; ric-rac ribbons from fg pool
export const ricracZigzagBraid: PatternGenerator = {
  name: 'ricrac-zigzag-braid',
  displayName: 'Ric-Rac Zigzag Braid',
  description: 'Rows of thick triangular-wave ric-rac trim braided in alternating phase',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rowSpacing = Math.max(6, BASE_ROW * granularity);
    const trimWeight = Math.max(1, getParam(options, paramDefs, 'trimWeight') * rowSpacing);
    const peakCount = Math.max(4, Math.round(getParam(options, paramDefs, 'peakCount')));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const { oy } = centeredGridOrigin(width, height, rowSpacing);

    const rows = Math.ceil(height / rowSpacing) + 4;
    const segW = width / peakCount;
    const amp = rowSpacing * 0.5;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let row = -2; row < rows; row++) {
      const baseY = row * rowSpacing + oy;
      // Alternate rows are half a segment out of phase so peaks interlock.
      const phaseShift = (row & 1) ? segW * 0.5 : 0;
      // rand() consumed once per row unconditionally.
      const wobble = (rand() * 2 - 1) * amp * 0.15;
      ctx.strokeStyle = fgColors[wrapIndex(row + colorOffset, fgColors.length)];
      ctx.lineWidth = trimWeight;
      ctx.beginPath();
      let started = false;
      for (let i = -1; i <= peakCount + 1; i++) {
        const x = i * segW + phaseShift;
        const y = baseY + ((i & 1) ? amp : -amp) + wobble;
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }
  },
};
