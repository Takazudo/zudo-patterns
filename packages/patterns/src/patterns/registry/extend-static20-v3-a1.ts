import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { varveCoreChronology } from '../varve-core-chronology.js';
import { microplateAssayArray } from '../microplate-assay-array.js';
import { loomDrawdownDraft } from '../loom-drawdown-draft.js';

export const extendStatic20V3A1: PatternGenerator[] = [
  varveCoreChronology,
  microplateAssayArray,
  loomDrawdownDraft,
];
