import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'cosmic-kirakira-mist';

// scheme-mode: semantic - bg + cosmic mist and kirakira dust from fg pool
export const cosmicKirakiraMist: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Cosmic Kirakira Mist',
    description: 'Nebula-like soft mist, glitter dust, and scattered kirakira stars for a luminous cosmic background.',
  }),
};
