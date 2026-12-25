import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { cableCarPeaks } from '../cable-car-peaks.js';
import { hotAirBalloonDrift } from '../hot-air-balloon-drift.js';
import { kiteFestivalTails } from '../kite-festival-tails.js';
import { lighthouseBeamCoast } from '../lighthouse-beam-coast.js';
import { paperPlaneLoops } from '../paper-plane-loops.js';

export const creative50r2B05: PatternGenerator[] = [
  hotAirBalloonDrift,
  paperPlaneLoops,
  kiteFestivalTails,
  lighthouseBeamCoast,
  cableCarPeaks,
];
