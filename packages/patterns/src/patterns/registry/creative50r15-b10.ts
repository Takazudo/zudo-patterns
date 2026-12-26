import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { archiveCorridorClerks } from '../archive-corridor-clerks.js';
import { clothesPegAcrobats } from '../clothes-peg-acrobats.js';
import { lanternWalkEvening } from '../lantern-walk-evening.js';
import { lavaOvenBakers } from '../lava-oven-bakers.js';
import { pocketCreaturePatches } from '../pocket-creature-patches.js';

export const creative50r15B10: PatternGenerator[] = [
  lanternWalkEvening,
  lavaOvenBakers,
  pocketCreaturePatches,
  archiveCorridorClerks,
  clothesPegAcrobats,
];
