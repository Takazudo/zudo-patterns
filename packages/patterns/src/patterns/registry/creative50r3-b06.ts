import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { isometricRoomBoxes } from '../isometric-room-boxes.js';
import { pinballPlayfield } from '../pinball-playfield.js';
import { robotAssemblyLine } from '../robot-assembly-line.js';
import { vendingMachineNight } from '../vending-machine-night.js';
import { voxelIslandDioramas } from '../voxel-island-dioramas.js';

export const creative50r3B06: PatternGenerator[] = [
  robotAssemblyLine,
  pinballPlayfield,
  vendingMachineNight,
  voxelIslandDioramas,
  isometricRoomBoxes,
];
