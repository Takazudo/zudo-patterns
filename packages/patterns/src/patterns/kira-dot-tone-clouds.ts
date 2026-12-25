import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'kira-dot-tone-clouds';

// scheme-mode: semantic - bg + kira dot-tone clouds from fg pool
export const kiraDotToneClouds: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Kira Dot-Tone Clouds',
    description: 'Screentone dot clouds punctuated by sparkle highlights, suggesting dreamy manga tone patches.',
  }),
};
