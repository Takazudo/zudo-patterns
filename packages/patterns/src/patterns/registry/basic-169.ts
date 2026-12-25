import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { leopardRosetteCluster } from '../leopard-rosette-cluster.js';
import { zebraDazzleStripes } from '../zebra-dazzle-stripes.js';
import { giraffePatchMosaic } from '../giraffe-patch-mosaic.js';
import { snakeScaleDiamond } from '../snake-scale-diamond.js';
import { peacockFeatherEyes } from '../peacock-feather-eyes.js';
import { leafVeinNetwork } from '../leaf-vein-network.js';
import { fernFrondSpiral } from '../fern-frond-spiral.js';
import { coralFanBranches } from '../coral-fan-branches.js';
import { lilyPadCluster } from '../lily-pad-cluster.js';
import { pineconeSpiralScales } from '../pinecone-spiral-scales.js';
import { seashellNautilusSpiral } from '../seashell-nautilus-spiral.js';
import { monsteraLeafHoles } from '../monstera-leaf-holes.js';

// Batch 169 — Nature, Botanical & Animal +12 (static): animal prints, leaf/fern
// venation, coral, lily pads, phyllotactic cones/shells, fenestrated leaves.
export const basic169: PatternGenerator[] = [
  leopardRosetteCluster,
  zebraDazzleStripes,
  giraffePatchMosaic,
  snakeScaleDiamond,
  peacockFeatherEyes,
  leafVeinNetwork,
  fernFrondSpiral,
  coralFanBranches,
  lilyPadCluster,
  pineconeSpiralScales,
  seashellNautilusSpiral,
  monsteraLeafHoles,
];
