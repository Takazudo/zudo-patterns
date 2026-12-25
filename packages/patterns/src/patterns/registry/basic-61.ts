import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { ogee } from '../ogee.js';
import { rollingHills } from '../rolling-hills.js';
import { undulatingRibbon } from '../undulating-ribbon.js';

// Batch 61 — Waves & Scallops family gap-fill (epic pgen#2800). Patterns added in Wave 2.
export const basic61: PatternGenerator[] = [
  ogee,
  rollingHills,
  undulatingRibbon,
];
