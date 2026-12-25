import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { threeStrandPlait } from '../three-strand-plait.js';
import { turksHead } from '../turks-head.js';
import { carrickGrid } from '../carrick-grid.js';
import { endlessKnot } from '../endless-knot.js';
import { plaitworkBands } from '../plaitwork-bands.js';
import { matWeaveKnot } from '../mat-weave-knot.js';
import { brunnianRings } from '../brunnian-rings.js';
import { sennitBraid } from '../sennit-braid.js';
import { knotworkRoundel } from '../knotwork-roundel.js';
import { macrameMesh } from '../macrame-mesh.js';

// Batch 42 — Knot & braid lattices (epic pgen#2659, Pattern Pack 200). Filled by the batch-42 impl task.
export const basic42: PatternGenerator[] = [
  threeStrandPlait,
  turksHead,
  carrickGrid,
  endlessKnot,
  plaitworkBands,
  matWeaveKnot,
  brunnianRings,
  sennitBraid,
  knotworkRoundel,
  macrameMesh,
];
