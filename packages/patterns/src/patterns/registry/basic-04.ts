import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { checkerboard } from '../checkerboard.js';
import { gingham } from '../gingham.js';
import { buffaloCheck } from '../buffalo-check.js';
import { harlequin } from '../harlequin.js';
import { pixelCheck } from '../pixel-check.js';
import { tattersall } from '../tattersall.js';
import { nestedSquares } from '../nested-squares.js';
import { brickSquares } from '../brick-squares.js';

export const basic04: PatternGenerator[] = [
  checkerboard,
  gingham,
  buffaloCheck,
  harlequin,
  pixelCheck,
  tattersall,
  nestedSquares,
  brickSquares,
];
