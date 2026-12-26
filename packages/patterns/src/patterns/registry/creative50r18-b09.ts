import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { chessPieceHolidays } from '../chess-piece-holidays.js';
import { dungeonCleaningDay } from '../dungeon-cleaning-day.js';
import { openBirdcageDoors } from '../open-birdcage-doors.js';
import { pyramidBuilderPicnic } from '../pyramid-builder-picnic.js';
import { seabedWreckChart } from '../seabed-wreck-chart.js';

export const creative50r18B09: PatternGenerator[] = [
  pyramidBuilderPicnic,
  dungeonCleaningDay,
  seabedWreckChart,
  chessPieceHolidays,
  openBirdcageDoors,
];
