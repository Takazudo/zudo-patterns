import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { hillshadeRelief } from '../hillshade-relief.js';
import { bathymetricTints } from '../bathymetric-tints.js';
import { cadastralParcels } from '../cadastral-parcels.js';
import { riverWatershed } from '../river-watershed.js';
import { isobarMap } from '../isobar-map.js';
import { trailNetwork } from '../trail-network.js';
import { slopeHachure } from '../slope-hachure.js';
import { tectonicPlates } from '../tectonic-plates.js';
import { windBarbs } from '../wind-barbs.js';
import { choroplethGrid } from '../choropleth-grid.js';

// Batch 53 — Cartographic & topographic styles (epic pgen#2659, Pattern Pack 200).
export const basic53: PatternGenerator[] = [
  hillshadeRelief,
  bathymetricTints,
  cadastralParcels,
  riverWatershed,
  isobarMap,
  trailNetwork,
  slopeHachure,
  tectonicPlates,
  windBarbs,
  choroplethGrid,
];
