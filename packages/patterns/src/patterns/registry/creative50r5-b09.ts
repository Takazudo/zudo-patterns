import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { cellophaneShapeOverlaps } from '../cellophane-shape-overlaps.js';
import { concreteStairShadows } from '../concrete-stair-shadows.js';
import { glassBrickRefraction } from '../glass-brick-refraction.js';
import { laceCurtainWindow } from '../lace-curtain-window.js';
import { sunThroughBlinds } from '../sun-through-blinds.js';

export const creative50r5B09: PatternGenerator[] = [
  sunThroughBlinds,
  glassBrickRefraction,
  cellophaneShapeOverlaps,
  concreteStairShadows,
  laceCurtainWindow,
];
