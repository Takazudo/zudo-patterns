import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

/** Not registered. Its shader does not compile. */
export const brokenShader: PatternGenerator = {
  name: 'broken-shader',
  displayName: 'Broken Shader',
  description: 'Draws on the CPU only',
  paramDefs: [granularityParam()],
  animatable: { defaultDurationMs: 3000, defaultFps: 30, loopable: true },
  gpu: {
    programName: 'broken-shader',
    loadFragSource: () => import('./broken-shader.frag?raw').then((m) => m.default),
  },
  generate(ctx, { width, height, colorScheme }) {
    ctx.fillStyle = colorScheme.palette[1];
    ctx.fillRect(0, 0, width, height);
  },
};
