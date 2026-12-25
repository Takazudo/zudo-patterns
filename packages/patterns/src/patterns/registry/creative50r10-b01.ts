import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { elevatorTowerShafts } from '../elevator-tower-shafts.js';
import { fireEscapeNeighbours } from '../fire-escape-neighbours.js';
import { parachuteDropCanopies } from '../parachute-drop-canopies.js';
import { tightropeTownLines } from '../tightrope-town-lines.js';
import { waterClockAutomata } from '../water-clock-automata.js';

export const creative50r10B01: PatternGenerator[] = [
  waterClockAutomata,
  elevatorTowerShafts,
  fireEscapeNeighbours,
  tightropeTownLines,
  parachuteDropCanopies,
];
