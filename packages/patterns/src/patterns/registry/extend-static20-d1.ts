import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { bubbleChamberTracks } from '../bubble-chamber-tracks.js';
import { gravitationalLensArcs } from '../gravitational-lens-arcs.js';
import { widmanstattenBands } from '../widmanstatten-bands.js';

export const extendStatic20D1: PatternGenerator[] = [
  bubbleChamberTracks,
  gravitationalLensArcs,
  widmanstattenBands,
];
