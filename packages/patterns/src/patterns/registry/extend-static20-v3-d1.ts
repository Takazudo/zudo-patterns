import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { bastionFortPlan } from '../bastion-fort-plan.js';
import { relayLadderLogic } from '../relay-ladder-logic.js';

export const extendStatic20V3D1: PatternGenerator[] = [bastionFortPlan, relayLadderLogic];
