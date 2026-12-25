import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';

// A comment may say Math.random or fillText. The call below may not.
export const forbidden: PatternGenerator = {
  name: 'lab-forbidden',
  displayName: 'Forbidden',
  description: 'Pattern Lab test fixture',
  paramDefs: [],
  generate(ctx) {
    ctx.fillText('x', Math.random(), 0);
  },
};
