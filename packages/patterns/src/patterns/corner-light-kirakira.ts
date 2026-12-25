import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'corner-light-kirakira';

// scheme-mode: semantic - bg + corner light pools and kirakira accents from fg pool
export const cornerLightKirakira: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Corner Light Kirakira',
    description: 'Two soft corner light pools sprinkled with kirakira accents, framing photos without crowding the middle.',
  }),
};
