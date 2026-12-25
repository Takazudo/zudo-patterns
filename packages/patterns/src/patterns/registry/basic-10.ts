import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { circlesGrid } from '../circles-grid.js';
import { circlesConcentric } from '../circles-concentric.js';
import { ringsInterlock } from '../rings-interlock.js';
import { bubbles } from '../bubbles.js';
import { circleDotGrid } from '../circle-dot-grid.js';
import { halfCircles } from '../half-circles.js';
import { circleQuarters } from '../circle-quarters.js';
import { pennyRound } from '../penny-round.js';

export const basic10: PatternGenerator[] = [
  circlesGrid,
  circlesConcentric,
  ringsInterlock,
  bubbles,
  circleDotGrid,
  halfCircles,
  circleQuarters,
  pennyRound,
];
