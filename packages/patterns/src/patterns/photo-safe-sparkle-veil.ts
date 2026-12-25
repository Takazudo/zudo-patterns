import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'photo-safe-sparkle-veil';

// scheme-mode: semantic - bg + sparse photo-safe sparkle veil from fg pool
export const photoSafeSparkleVeil: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Photo-Safe Sparkle Veil',
    description: 'A sparse edge-weighted sparkle veil with a deliberately quiet center for photos, portraits, or illustrations.',
  }),
};
