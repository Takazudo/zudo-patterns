import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { pythagorasTree } from '../pythagoras-tree.js';
import { sierpinskiTriangle } from '../sierpinski-triangle.js';
import { cantorDust } from '../cantor-dust.js';
import { hTree } from '../h-tree.js';
import { vicsekFractal } from '../vicsek-fractal.js';
import { levyCurve } from '../levy-curve.js';
import { tSquareFractal } from '../t-square-fractal.js';
import { boxFractal } from '../box-fractal.js';
import { kochIsland } from '../koch-island.js';
import { mcworterPentigree } from '../mcworter-pentigree.js';
import { fractalCross } from '../fractal-cross.js';
import { apollonianRings } from '../apollonian-rings.js';

// Batch 25 — fractal / recursive geometry. Square trees, gaskets, dust, and
// Koch/star curves driven by depth-capped recursion.
export const basic25: PatternGenerator[] = [
  pythagorasTree,
  sierpinskiTriangle,
  cantorDust,
  hTree,
  vicsekFractal,
  levyCurve,
  tSquareFractal,
  boxFractal,
  kochIsland,
  mcworterPentigree,
  fractalCross,
  apollonianRings,
];
