import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'kirakira-star-confetti';

// scheme-mode: semantic - bg + mixed sparkle confetti from fg pool
export const kirakiraStarConfetti: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Kirakira Star Confetti',
    description: 'Mixed four-point sparkles, tiny crosses, and glitter dots scattered like celebratory kirakira confetti.',
  }),
};
