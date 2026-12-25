import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'size', label: 'Size', min: 0.1, max: 0.4, step: 0.05, defaultValue: 0.2 },
  granularityParam(),
];

export const plainSquares: PatternGenerator = {
  name: 'plain-squares',
  displayName: 'Plain Squares',
  description: 'Squares at random places',
  paramDefs,
  generate(ctx, options) {
    options = randomizeDefaults(options, paramDefs, options.rand, getStaticParamKeys(paramDefs));
    const { width, height, rand } = options;
    const { fgColors } = setupPatternRender(ctx, options);
    const side =
      (Math.min(width, height) * getParam(options, paramDefs, 'size')) /
      Math.sqrt(getParam(options, paramDefs, 'granularity'));
    for (let i = 0; i < 12; i++) {
      ctx.fillStyle = fgColors[i % fgColors.length];
      ctx.fillRect(rand() * (width - side), rand() * (height - side), side, side);
    }
  },
};
