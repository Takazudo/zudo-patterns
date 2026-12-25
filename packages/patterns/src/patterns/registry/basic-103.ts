import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contourDrift } from '../contour-drift.js';
import { hillshadeOrbit } from '../hillshade-orbit.js';
import { bathymetricRise } from '../bathymetric-rise.js';
import { isobarSystemDrift } from '../isobar-system-drift.js';
import { riverMeanderPulse } from '../river-meander-pulse.js';
import { coldFrontSweep } from '../cold-front-sweep.js';
import { choroplethShimmer } from '../choropleth-shimmer.js';
import { windBarbRotor } from '../wind-barb-rotor.js';
import { hachureSunShade } from '../hachure-sun-shade.js';

// Batch 103 — Maps & Terrain family ANIMATED parity-to-30 (epic pgen#2808).
export const basic103: PatternGenerator[] = [
  contourDrift,
  hillshadeOrbit,
  bathymetricRise,
  isobarSystemDrift,
  riverMeanderPulse,
  coldFrontSweep,
  choroplethShimmer,
  windBarbRotor,
  hachureSunShade,
];
