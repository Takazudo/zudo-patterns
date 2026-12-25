import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'soil-survey-polygons';

// scheme-mode: semantic - bg + parcel-like soil polygons and stipple samples from fg pool
export const soilSurveyPolygons: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Soil Survey Polygons',
    description:
      'Irregular survey-map polygons filled with quiet tint variation and stipple samples, resembling a pedology or land-use atlas plate.',
  }),
};
