import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { lensBulgeDots } from '../lens-bulge-dots.js';
import { sphereStudGrid } from '../sphere-stud-grid.js';
import { domeRivetField } from '../dome-rivet-field.js';
import { gravityDimple } from '../gravity-dimple.js';
import { fisheyeMesh } from '../fisheye-mesh.js';

// Batch 129 — Parallax 3D static pack (epic pgen#2900): Spherical / Lens Bulge.
export const basic129: PatternGenerator[] = [
  lensBulgeDots,
  sphereStudGrid,
  domeRivetField,
  gravityDimple,
  fisheyeMesh,
];
