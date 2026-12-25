import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { brokenStripes } from '../broken-stripes.js';
import { morseCodeLines } from '../morse-code-lines.js';
import { ribbonFold } from '../ribbon-fold.js';
import { combTeeth } from '../comb-teeth.js';
import { barcodeBands } from '../barcode-bands.js';
import { doubleHatch } from '../double-hatch.js';
import { zebraStripes } from '../zebra-stripes.js';
import { stripeShadow } from '../stripe-shadow.js';
import { flutedColumns } from '../fluted-columns.js';
import { dashRows } from '../dash-rows.js';
import { awningStripes } from '../awning-stripes.js';
import { corduroy } from '../corduroy.js';

export const basic14: PatternGenerator[] = [
  brokenStripes,
  morseCodeLines,
  ribbonFold,
  combTeeth,
  barcodeBands,
  doubleHatch,
  zebraStripes,
  stripeShadow,
  flutedColumns,
  dashRows,
  awningStripes,
  corduroy,
];
