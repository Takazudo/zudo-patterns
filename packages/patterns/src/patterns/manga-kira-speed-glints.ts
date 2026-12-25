import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'manga-kira-speed-glints';

// scheme-mode: semantic - bg + manga speedline glints from fg pool
export const mangaKiraSpeedGlints: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Manga Kira Speed Glints',
    description: 'Speedline-adjacent static glints radiating through a manga panel field without becoming an animated effect.',
  }),
};
