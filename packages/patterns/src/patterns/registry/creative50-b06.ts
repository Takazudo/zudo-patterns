import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { beachDayOverhead } from '../beach-day-overhead.js';
import { cutawayHouseRooms } from '../cutaway-house-rooms.js';
import { parkingLotOverhead } from '../parking-lot-overhead.js';
import { poolLaneSwimmers } from '../pool-lane-swimmers.js';
import { sportsCourtLines } from '../sports-court-lines.js';

export const creative50B06: PatternGenerator[] = [
  sportsCourtLines,
  poolLaneSwimmers,
  beachDayOverhead,
  parkingLotOverhead,
  cutawayHouseRooms,
];
