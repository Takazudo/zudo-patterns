import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { halftoneRadial } from '../halftone-radial.js';
import { dotMatrixFade } from '../dot-matrix-fade.js';
import { bubbleCluster } from '../bubble-cluster.js';
import { dotSpiral } from '../dot-spiral.js';
import { donutGrid } from '../donut-grid.js';
import { pearlStrings } from '../pearl-strings.js';
import { targetRings } from '../target-rings.js';
import { dotWaveRows } from '../dot-wave-rows.js';
import { scatteredRings } from '../scattered-rings.js';
import { dotGradientField } from '../dot-gradient-field.js';
import { rippleDots } from '../ripple-dots.js';
import { eyeGrid } from '../eye-grid.js';

export const basic15: PatternGenerator[] = [
  halftoneRadial,
  dotMatrixFade,
  bubbleCluster,
  dotSpiral,
  donutGrid,
  pearlStrings,
  targetRings,
  dotWaveRows,
  scatteredRings,
  dotGradientField,
  rippleDots,
  eyeGrid,
];
