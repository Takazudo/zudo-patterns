import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { zigzagLines } from '../zigzag-lines.js';
import { zigzagBands } from '../zigzag-bands.js';
import { sawtooth } from '../sawtooth.js';
import { doubleZigzag } from '../double-zigzag.js';
import { zigzagDotted } from '../zigzag-dotted.js';
import { zigzagVertical } from '../zigzag-vertical.js';
import { flameStitch } from '../flame-stitch.js';
import { zigzagThick } from '../zigzag-thick.js';

export const basic07: PatternGenerator[] = [
  zigzagLines,
  zigzagBands,
  sawtooth,
  doubleZigzag,
  zigzagDotted,
  zigzagVertical,
  flameStitch,
  zigzagThick,
];
