import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { penroseKiteDart } from '../penrose-kite-dart.js';
import { pinwheelFractalTiling } from '../pinwheel-fractal-tiling.js';
import { quasicrystalOctagonalGrid } from '../quasicrystal-octagonal-grid.js';
import { rhombitrihexagonalMosaic } from '../rhombitrihexagonal-mosaic.js';
import { snubTrihexagonalWeave } from '../snub-trihexagonal-weave.js';
import { starOctagonInterlace } from '../star-octagon-interlace.js';
import { truncatedHexagonalTiling } from '../truncated-hexagonal-tiling.js';
import { ammannBeenkerRhombi } from '../ammann-beenker-rhombi.js';
import { cairoPentagonLattice } from '../cairo-pentagon-lattice.js';
import { floretHexagonRosette } from '../floret-hexagon-rosette.js';
import { escherInterlockTiles } from '../escher-interlock-tiles.js';
import { hexagramStarTessellation } from '../hexagram-star-tessellation.js';

// Batch 151 — Structure +20 (epic pgen#2956): Tessellations & Tilings +12 (static).
export const basic151: PatternGenerator[] = [
  penroseKiteDart,
  pinwheelFractalTiling,
  quasicrystalOctagonalGrid,
  rhombitrihexagonalMosaic,
  snubTrihexagonalWeave,
  starOctagonInterlace,
  truncatedHexagonalTiling,
  ammannBeenkerRhombi,
  cairoPentagonLattice,
  floretHexagonRosette,
  escherInterlockTiles,
  hexagramStarTessellation,
];
