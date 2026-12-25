import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { bulgingChecker } from '../bulging-checker.js';
import { wavyLineBulge } from '../wavy-line-bulge.js';
import { heringFan } from '../hering-fan.js';
import { zollnerTilt } from '../zollner-tilt.js';
import { ouchiShift } from '../ouchi-shift.js';
import { cafeSpiral } from '../cafe-spiral.js';
import { scintillatingGrid } from '../scintillating-grid.js';
import { anamorphicStretch } from '../anamorphic-stretch.js';
import { impossibleCubeField } from '../impossible-cube-field.js';
import { fraserCords } from '../fraser-cords.js';

// Batch 44 — Optical & anamorphic illusions (epic pgen#2659, Pattern Pack 200). Filled by the batch-44 impl task.
export const basic44: PatternGenerator[] = [
  bulgingChecker,
  wavyLineBulge,
  heringFan,
  zollnerTilt,
  ouchiShift,
  cafeSpiral,
  scintillatingGrid,
  anamorphicStretch,
  impossibleCubeField,
  fraserCords,
];
