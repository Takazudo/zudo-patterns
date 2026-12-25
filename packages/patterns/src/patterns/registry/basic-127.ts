import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { barrelRibs } from '../barrel-ribs.js';
import { rollingCylinders } from '../rolling-cylinders.js';
import { roundedRibWeave } from '../rounded-rib-weave.js';
import { spoolBundle } from '../spool-bundle.js';
import { curvedSlatWall } from '../curved-slat-wall.js';

// Batch 127 — Parallax 3D static pack (epic pgen#2900): Cylinder / Tube Curvature.
export const basic127: PatternGenerator[] = [
  barrelRibs,
  rollingCylinders,
  roundedRibWeave,
  spoolBundle,
  curvedSlatWall,
];
