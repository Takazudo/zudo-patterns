import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { rmRoundedCube } from '../rm-rounded-cube.js';
import { rmTorusKnot } from '../rm-torus-knot.js';
import { rmMorphPrimitive } from '../rm-morph-primitive.js';
import { rmMetaballs3d } from '../rm-metaballs3d.js';
import { rmInfiniteColumns } from '../rm-infinite-columns.js';

// Batch 39 — raymarched SDF showcase (epic pgen#2637). True single-pass sphere-traced
// SDFs (≤48 steps): rounded cube / torus-knot / morph / 3D metaballs / columns.
export const basic39: PatternGenerator[] = [
  rmRoundedCube,
  rmTorusKnot,
  rmMorphPrimitive,
  rmMetaballs3d,
  rmInfiniteColumns,
];
