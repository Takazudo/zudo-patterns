import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'toothVariation',
    label: 'Tooth Variation',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  {
    // Tooth spacing in px at granularity=1 (hardcoded-const was 12).
    type: 'slider',
    key: 'toothDensity',
    label: 'Tooth Density',
    min: 6,
    max: 30,
    step: 2,
    defaultValue: 12,
  },
  colorOffsetParam(),
];

/**
 * Comb Teeth — horizontal baselines each sprouting regularly spaced
 * perpendicular teeth of varying length, like a row of combs stacked down
 * the canvas. Teeth alternate up/down off each baseline.
 */
// scheme-mode: semantic
export const combTeeth: PatternGenerator = {
  name: 'comb-teeth',
  displayName: 'Comb Teeth',
  description: 'Rows of evenly spaced upright strokes rising from horizontal baselines at varying heights, like the teeth of a comb or a row of fence pickets',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const { width, height, rand } = options;

    const g = getParam(options, paramDefs, 'granularity');
    const toothVariation = getParam(options, paramDefs, 'toothVariation');
    const toothDensityBase = getParam(options, paramDefs, 'toothDensity');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const rowHeight = 40 / g;
    const toothSpacing = toothDensityBase / g;
    const toothWidth = Math.max(2, toothSpacing * 0.35);
    const baselineThickness = Math.max(2, rowHeight * 0.08);
    const maxTooth = rowHeight * 0.55;

    const rowCount = Math.ceil(height / rowHeight) + 4;
    const toothCount = Math.ceil(width / toothSpacing) + 4;

    // Anchor row grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, rowHeight);

    for (let row = -2; row < rowCount; row++) {
      const idx = wrapIndex(row + colorOffset, fgColors.length);
      ctx.fillStyle = fgColors[idx];
      const baseY = row * rowHeight + oy + rowHeight / 2;

      // Baseline.
      ctx.fillRect(0, baseY - baselineThickness / 2, width, baselineThickness);

      for (let t = -2; t < toothCount; t++) {
        const x = t * toothSpacing;
        const len = maxTooth * (1 - toothVariation + rand() * toothVariation);
        const up = (t & 1) === 0;
        if (up) {
          ctx.fillRect(x, baseY - len, toothWidth, len);
        } else {
          ctx.fillRect(x, baseY, toothWidth, len);
        }
      }
    }
  },
};
