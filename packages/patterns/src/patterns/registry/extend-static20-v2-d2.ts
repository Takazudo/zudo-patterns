import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { sewingPatternTissueOverlay } from '../sewing-pattern-tissue-overlay.js';
import { tornPosterLayers } from '../torn-poster-layers.js';

export const extendStatic20V2D2: PatternGenerator[] = [
  sewingPatternTissueOverlay,
  tornPosterLayers,
];
