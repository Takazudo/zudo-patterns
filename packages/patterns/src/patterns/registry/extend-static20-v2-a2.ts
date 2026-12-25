import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { portolanRhumbChart } from '../portolan-rhumb-chart.js';
import { railwaySwitchyardPlan } from '../railway-switchyard-plan.js';

export const extendStatic20V2A2: PatternGenerator[] = [
  portolanRhumbChart,
  railwaySwitchyardPlan,
];
