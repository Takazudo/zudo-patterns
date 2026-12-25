import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { fermatSpiralBloom } from '../fermat-spiral-bloom.js';
import { logarithmicSpiralArms } from '../logarithmic-spiral-arms.js';
import { archimedeanSpiralRings } from '../archimedean-spiral-rings.js';
import { rhodoneaRosette } from '../rhodonea-rosette.js';
import { lissajousLatticeKnit } from '../lissajous-lattice-knit.js';
import { cardioidCausticFan } from '../cardioid-caustic-fan.js';
import { limaconLoopNest } from '../limacon-loop-nest.js';
import { epitrochoidGearWreath } from '../epitrochoid-gear-wreath.js';
import { hypotrochoidStarMesh } from '../hypotrochoid-star-mesh.js';
import { clothoidEulerRibbon } from '../clothoid-euler-ribbon.js';
import { sineMoireInterference } from '../sine-moire-interference.js';
import { maurerWebBurst } from '../maurer-web-burst.js';

// Batch 163 — Generative +20 (epic pgen#2957): Curves & Spirographs +12 (static).
export const basic163: PatternGenerator[] = [
  fermatSpiralBloom,
  logarithmicSpiralArms,
  archimedeanSpiralRings,
  rhodoneaRosette,
  lissajousLatticeKnit,
  cardioidCausticFan,
  limaconLoopNest,
  epitrochoidGearWreath,
  hypotrochoidStarMesh,
  clothoidEulerRibbon,
  sineMoireInterference,
  maurerWebBurst,
];
