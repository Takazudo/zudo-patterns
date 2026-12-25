import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { pianolaRollPerforations } from '../pianola-roll-perforations.js';
import { semaphoreSignalField } from '../semaphore-signal-field.js';

export const extendStatic20V2D1: PatternGenerator[] = [
  pianolaRollPerforations,
  semaphoreSignalField,
];
