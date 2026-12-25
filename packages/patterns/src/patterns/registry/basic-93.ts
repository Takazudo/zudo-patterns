import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contourFlow } from '../contour-flow.js';
import { bathymetricTide } from '../bathymetric-tide.js';
import { hillshadeSweep } from '../hillshade-sweep.js';
import { weatherFront } from '../weather-front.js';
import { isobarDrift } from '../isobar-drift.js';
import { riverMeanderFlow } from '../river-meander-flow.js';
import { glacierCreep } from '../glacier-creep.js';
import { thermalPlume } from '../thermal-plume.js';

// Batch 93 — Maps & Terrain family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic93: PatternGenerator[] = [
  contourFlow,
  bathymetricTide,
  hillshadeSweep,
  weatherFront,
  isobarDrift,
  riverMeanderFlow,
  glacierCreep,
  thermalPlume,
];
