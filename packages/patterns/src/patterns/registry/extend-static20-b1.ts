import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { soapFilmIridescence } from '../soap-film-iridescence.js';
import { fingerprintRidgeDislocations } from '../fingerprint-ridge-dislocations.js';
import { kelvinWakeWedges } from '../kelvin-wake-wedges.js';

export const extendStatic20B1: PatternGenerator[] = [
  soapFilmIridescence,
  fingerprintRidgeDislocations,
  kelvinWakeWedges,
];
