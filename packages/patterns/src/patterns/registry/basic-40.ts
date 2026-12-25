import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { ammannBeenker } from '../ammann-beenker.js';
import { ammannBars } from '../ammann-bars.js';
import { socolarTwelvefold } from '../socolar-twelvefold.js';
import { pinwheelSubstitution } from '../pinwheel-substitution.js';
import { robinsonTriangles } from '../robinson-triangles.js';
import { danzerSevenfold } from '../danzer-sevenfold.js';
import { tubingenTriangle } from '../tubingen-triangle.js';
import { cyclotomicDust } from '../cyclotomic-dust.js';
import { multigridRhombus } from '../multigrid-rhombus.js';
import { beenkerOctagonStar } from '../beenker-octagon-star.js';

// Batch 40 — Quasicrystals & aperiodic tilings (epic pgen#2659, Pattern Pack 200). Filled by the batch-40 impl task.
export const basic40: PatternGenerator[] = [
  ammannBeenker,
  ammannBars,
  socolarTwelvefold,
  pinwheelSubstitution,
  robinsonTriangles,
  danzerSevenfold,
  tubingenTriangle,
  cyclotomicDust,
  multigridRhombus,
  beenkerOctagonStar,
];
