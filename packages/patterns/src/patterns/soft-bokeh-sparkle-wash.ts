import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'soft-bokeh-sparkle-wash';

// scheme-mode: semantic - bg + bokeh sparkle wash from fg pool
export const softBokehSparkleWash: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Soft Bokeh Sparkle Wash',
    description: 'Soft bokeh light discs with small embedded twinkles, creating a gentle sparkle wash for layered compositions.',
  }),
};
