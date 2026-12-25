import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bands', label: 'Bands', min: 2, max: 12, step: 1, defaultValue: 6 },
  granularityParam(),
];

/** Vertical bands in palette colours 1 to 3 that move right by one band per second. */
export const slidingBands: PatternGenerator = {
  name: 'sliding-bands',
  displayName: 'Sliding Bands',
  description: 'Bands that move sideways',
  paramDefs,
  animatable: { defaultDurationMs: 3000, defaultFps: 30, loopable: true },
  gpu: {
    programName: 'sliding-bands',
    loadFragSource: () => import('./sliding-bands.frag?raw').then((m) => m.default),
    buildUniforms: (options) => ({ u_bands: getParam(options, paramDefs, 'bands') }),
  },
  generate(ctx, options) {
    options = randomizeDefaults(options, paramDefs, options.rand, getStaticParamKeys(paramDefs));
    const { width, height, colorScheme, timeSec = 0 } = options;
    const band = width / getParam(options, paramDefs, 'bands');
    const shift = timeSec % 3;
    for (let i = -3; i * band < width; i++) {
      ctx.fillStyle = colorScheme.palette[1 + (((i % 3) + 3) % 3)];
      ctx.fillRect((i + shift) * band, 0, band + 1, height);
    }
  },
};
