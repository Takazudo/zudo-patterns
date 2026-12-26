import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { commuterTrainDoze } from '../commuter-train-doze.js';
import { letterSortingRacks } from '../letter-sorting-racks.js';
import { movingDayLorries } from '../moving-day-lorries.js';
import { nightShiftWindows } from '../night-shift-windows.js';
import { roofSlateSwallows } from '../roof-slate-swallows.js';

export const creative50r15B04: PatternGenerator[] = [
  movingDayLorries,
  roofSlateSwallows,
  nightShiftWindows,
  letterSortingRacks,
  commuterTrainDoze,
];
