import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'stripesPerGroup',
    label: 'Stripes per Group',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.5,
    max: 8,
    step: 0.5,
    defaultValue: 2.5,
  },
  {
    type: 'slider',
    key: 'lineSpacing',
    label: 'Line Spacing',
    min: 1,
    max: 20,
    step: 0.5,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'groupGap',
    label: 'Group Gap',
    min: 2,
    max: 40,
    step: 1,
    defaultValue: 10,
    advanced: true,
  },
];

/**
 * Repeating clusters of thin stripes separated by bg gaps.
 * Creates a rhythmic grouped-stripe pattern where each cluster of N thin
 * same-color lines is followed by a visible background gap.
 */
// scheme-mode: semantic
export const stripesGrouped: PatternGenerator = {
  name: 'stripes-grouped',
  displayName: 'Grouped Stripes',
  description: 'Clusters of thin stripes separated by background gaps',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;

    const g = getParam(options, paramDefs, 'granularity');
    const n = Math.round(getParam(options, paramDefs, 'stripesPerGroup'));
    // Math.max clamps enforce minimum visible widths at high granularity
    const lineW = Math.max(1.5, getParam(options, paramDefs, 'lineWidth') / g);
    const lineSpacing = Math.max(2, getParam(options, paramDefs, 'lineSpacing') / g);
    const gapAfterGroup = Math.max(6, getParam(options, paramDefs, 'groupGap') / g);

    // Group period = n lines + gap
    const groupPeriod = n * lineSpacing + gapAfterGroup;
    // Anchor the grouped-stripe phase about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, groupPeriod);
    const groupCount = Math.ceil(width / groupPeriod) + 4;

    for (let gi = -2; gi < groupCount; gi++) {
      const idx = wrapIndex(gi, fgColors.length);
      ctx.fillStyle = fgColors[idx];
      const groupX = gi * groupPeriod + ox;
      for (let li = 0; li < n; li++) {
        const x = groupX + li * lineSpacing;
        ctx.fillRect(x, 0, lineW, height);
      }
    }
  },
};
