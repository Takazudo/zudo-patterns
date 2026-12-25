import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { decoFan } from '../deco-fan.js';
import { decoSunburst } from '../deco-sunburst.js';
import { decoZiggurat } from '../deco-ziggurat.js';
import { decoShell } from '../deco-shell.js';
import { gatsbyGrid } from '../gatsby-grid.js';
import { decoSteppedArch } from '../deco-stepped-arch.js';
import { decoDiamondFan } from '../deco-diamond-fan.js';
import { decoSkyline } from '../deco-skyline.js';
import { decoPeacock } from '../deco-peacock.js';
import { decoChevronGold } from '../deco-chevron-gold.js';
import { decoRadiatingLines } from '../deco-radiating-lines.js';
import { decoLattice } from '../deco-lattice.js';

// Batch 23 — Art Deco / retro. Fans, sunbursts, ziggurats, lattices and skylines.
export const basic23: PatternGenerator[] = [
  decoFan,
  decoSunburst,
  decoZiggurat,
  decoShell,
  gatsbyGrid,
  decoSteppedArch,
  decoDiamondFan,
  decoSkyline,
  decoPeacock,
  decoChevronGold,
  decoRadiatingLines,
  decoLattice,
];
