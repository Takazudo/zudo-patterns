import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'brokenness',
    label: 'Brokenness',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.45,
  },
  {
    // Lane width in px at granularity=1 (hardcoded-const was 18).
    type: 'slider',
    key: 'stripeWidth',
    label: 'Stripe Width',
    min: 6,
    max: 40,
    step: 2,
    defaultValue: 18,
  },
  {
    // Max segment length in px at granularity=1 (hardcoded-const was 70).
    type: 'slider',
    key: 'segmentMax',
    label: 'Segment Length',
    min: 20,
    max: 120,
    step: 5,
    defaultValue: 70,
  },
  {
    type: 'toggle',
    key: 'horizontal',
    label: 'Horizontal',
    defaultValue: 0,
  },
  colorOffsetParam(),
];

/**
 * Broken Stripes — vertical (or horizontal) stripes randomly broken into
 * dashed, staggered segments. Each stripe lane is chopped into dashes of
 * varying length with gaps, producing a fragmented ribbon look.
 */
// scheme-mode: semantic
export const brokenStripes: PatternGenerator = {
  name: 'broken-stripes',
  displayName: 'Broken Stripes',
  description: 'Stripes randomly broken into dashed staggered segments',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const { width, height, rand } = options;

    const g = getParam(options, paramDefs, 'granularity');
    const brokenness = getParam(options, paramDefs, 'brokenness');
    const stripeWidthBase = getParam(options, paramDefs, 'stripeWidth');
    const segmentMax = getParam(options, paramDefs, 'segmentMax');
    const horizontal = getParam(options, paramDefs, 'horizontal') === 1;
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    // Along-lane length and cross-lane width.
    const laneWidth = stripeWidthBase / g;
    const segMin = (segmentMax * 0.23) / g;
    const segMax = segmentMax / g;

    // Treat the canvas in lane-major orientation; swap axes for horizontal.
    const laneSpan = horizontal ? height : width;
    const along = horizontal ? width : height;

    const laneCount = Math.ceil(laneSpan / laneWidth) + 4;

    // Anchor lane grid about the canvas center — see pattern-spec §"Granularity Root Point".
    // For vertical lanes (default), center on X; for horizontal lanes, center on Y.
    const { ox, oy } = centeredGridOrigin(width, height, laneWidth);
    const laneOffset = horizontal ? oy : ox;

    for (let lane = -2; lane < laneCount; lane++) {
      const idx = wrapIndex(lane + colorOffset, fgColors.length);
      ctx.fillStyle = fgColors[idx];
      const lanePos = lane * laneWidth + laneOffset;

      // Stagger each lane's starting phase.
      const phase = rand() * segMax;
      let pos = -phase - segMax;
      while (pos < along + segMax) {
        const segLen = segMin + rand() * (segMax - segMin);
        const draw = rand() > brokenness * 0.8;
        const gap = rand() * segLen * brokenness;
        if (draw) {
          if (horizontal) {
            ctx.fillRect(pos, lanePos, segLen, laneWidth - 1);
          } else {
            ctx.fillRect(lanePos, pos, laneWidth - 1, segLen);
          }
        }
        pos += segLen + gap;
      }
    }
  },
};
