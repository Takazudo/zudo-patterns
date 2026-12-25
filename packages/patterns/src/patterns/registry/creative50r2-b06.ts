import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { bicycleParade } from '../bicycle-parade.js';
import { containerPortStacks } from '../container-port-stacks.js';
import { ferrisWheelLights } from '../ferris-wheel-lights.js';
import { suspensionBridgeSpans } from '../suspension-bridge-spans.js';
import { trainWindowViews } from '../train-window-views.js';

export const creative50r2B06: PatternGenerator[] = [
  suspensionBridgeSpans,
  containerPortStacks,
  trainWindowViews,
  ferrisWheelLights,
  bicycleParade,
];
