import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'shojo-sparkle-screentone';

// scheme-mode: semantic - bg + shojo sparkle screentone from fg pool
export const shojoSparkleScreentone: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Shojo Sparkle Screentone',
    description: 'A shojo-manga sparkle screentone mixing soft dot texture with larger romantic four-point glints.',
  }),
};
