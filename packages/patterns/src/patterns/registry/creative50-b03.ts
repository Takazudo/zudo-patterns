import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { birdsOnWires } from '../birds-on-wires.js';
import { chameleonCamouflage } from '../chameleon-camouflage.js';
import { dachshundTangle } from '../dachshund-tangle.js';
import { flamingoNeckCurves } from '../flamingo-neck-curves.js';
import { octopusTentacleWeave } from '../octopus-tentacle-weave.js';

export const creative50B03: PatternGenerator[] = [
  octopusTentacleWeave,
  dachshundTangle,
  flamingoNeckCurves,
  birdsOnWires,
  chameleonCamouflage,
];
