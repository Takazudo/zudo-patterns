import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';

const names: string[] = [];

/** Not registered. Its file cannot be loaded. */
export const throwsOnLoad: PatternGenerator = {
  name: 'throws-on-load',
  displayName: names[0].toUpperCase(),
  description: 'Never seen',
  generate() {},
};
