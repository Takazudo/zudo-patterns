import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeKirakiraStaticPattern } from '../kirakira-static-30.js';

const PATTERN_NAME = 'panel-edge-spark-burst';

// scheme-mode: semantic - bg + panel-edge spark bursts from fg pool
export const panelEdgeSparkBurst: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeKirakiraStaticPattern({
    name: PATTERN_NAME,
    displayName: 'Panel Edge Spark Burst',
    description: 'Manga panel-edge spark bursts with short radiating lines and bright star accents near the frame.',
  }),
};
