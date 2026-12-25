import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Roller Size (Granularity)' }),
  colorOffsetParam(),
  {
    // Number of breaking-crest curls along each roller row.
    key: 'crestCount',
    label: 'Crests Per Row',
    type: 'slider',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
    advanced: true,
  },
  {
    // Crest curl height as a fraction of row spacing.
    key: 'curl',
    label: 'Crest Curl',
    type: 'slider',
    min: 0.3,
    max: 1.3,
    step: 0.05,
    defaultValue: 0.7,
    advanced: true,
  },
];

const BASE_ROW = 30;

/**
 * Wave Crests — rows of breaking-wave rollers. Each row is a solid swell whose
 * upper edge is a run of asymmetric crest curls (a gentle rise then a steep
 * curl-back), stacked like incoming surf.
 */
// scheme-mode: semantic — bg from palette[0]; roller swells from fg pool
export const waveCrestRollers: PatternGenerator = {
  name: 'wave-crest-rollers',
  displayName: 'Wave Crest Rollers',
  description: 'Stacked rows of breaking-wave rollers with curling crests',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rowSpacing = Math.max(8, BASE_ROW * granularity);
    const crestCount = Math.max(2, Math.round(getParam(options, paramDefs, 'crestCount')));
    const curl = getParam(options, paramDefs, 'curl') * rowSpacing;
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const { oy } = centeredGridOrigin(width, height, rowSpacing);

    const rows = Math.ceil(height / rowSpacing) + 4;
    const segW = width / crestCount;

    // Draw back-to-front (top rows first) so nearer rollers overlap farther ones.
    for (let row = -2; row < rows; row++) {
      const baseY = row * rowSpacing + oy;
      // Per-row crest phase — rand() consumed unconditionally.
      const phase = rand() * segW;
      ctx.fillStyle = fgColors[wrapIndex(row + colorOffset, fgColors.length)];
      ctx.beginPath();
      ctx.moveTo(-segW, baseY);
      // Upper edge: asymmetric crest curls via quadratic control points.
      for (let s = 0; s <= crestCount + 1; s++) {
        const x0 = (s - 1) * segW + phase;
        const xMid = x0 + segW * 0.65;
        const xEnd = x0 + segW;
        // Steep rise to the curl peak, then a dip back into the trough.
        ctx.quadraticCurveTo(xMid, baseY - curl, xEnd, baseY);
      }
      // Close down into a full band so the swell is solid.
      ctx.lineTo(width + segW, baseY + rowSpacing + curl);
      ctx.lineTo(-segW, baseY + rowSpacing + curl);
      ctx.closePath();
      ctx.fill();
    }
  },
};
