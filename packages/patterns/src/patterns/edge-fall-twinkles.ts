import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'edge-fall-twinkles';

// scheme-mode: semantic - bg + edge-weighted twinkles from fg pool
export const edgeFallTwinkles: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Edge-Fall Twinkles',
    description: 'Twinkles falling inward from the top and side edges, keeping the middle lighter for layered artwork.',
  }),
};
