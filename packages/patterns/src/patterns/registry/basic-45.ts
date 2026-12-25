import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { barnsleyFern } from '../barnsley-fern.js';
import { algaeLsystem } from '../algae-lsystem.js';
import { lsystemBush } from '../lsystem-bush.js';
import { coralPolyp } from '../coral-polyp.js';
import { dragonTree } from '../dragon-tree.js';
import { lichenSpread } from '../lichen-spread.js';
import { sympodialVine } from '../sympodial-vine.js';
import { seaweedFronds } from '../seaweed-fronds.js';
import { myceliumNetwork } from '../mycelium-network.js';
import { recursiveIvy } from '../recursive-ivy.js';

// Batch 45 — L-system & branching botanic (epic pgen#2659, Pattern Pack 200).
export const basic45: PatternGenerator[] = [
  barnsleyFern,
  algaeLsystem,
  lsystemBush,
  coralPolyp,
  dragonTree,
  lichenSpread,
  sympodialVine,
  seaweedFronds,
  myceliumNetwork,
  recursiveIvy,
];
