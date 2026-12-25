import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'pastel-kirakira-wallpaper';

// scheme-mode: semantic - bg + soft regular kirakira wallpaper marks from fg pool
export const pastelKirakiraWallpaper: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Pastel Kirakira Wallpaper',
    description: 'Soft evenly spaced kirakira twinkles for dreamy illustrated wallpaper and gentle decorative backgrounds.',
  }),
};
