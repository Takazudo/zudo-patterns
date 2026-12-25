import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { cantingWaxDots } from '../canting-wax-dots.js';
import { sonaKolamLoops } from '../sona-kolam-loops.js';

// extend-2 (indian-sea) — +2 static Indian & Southeast Asian patterns
export const extendIndianSea01: PatternGenerator[] = [
  cantingWaxDots,
  sonaKolamLoops,
];
