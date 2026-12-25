import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contourSurveyLines } from '../contour-survey-lines.js';
import { bathyDepthSounding } from '../bathy-depth-sounding.js';
import { streetBlockGrid } from '../street-block-grid.js';
import { braidedRiverNet } from '../braided-river-net.js';
import { reliefHachureShade } from '../relief-hachure-shade.js';
import { hillshadeCastGlow } from '../hillshade-cast-glow.js';
import { parcelPlatMap } from '../parcel-plat-map.js';
import { elevationTintBands } from '../elevation-tint-bands.js';
import { ridgelineCrestNet } from '../ridgeline-crest-net.js';
import { watershedBasinNet } from '../watershed-basin-net.js';
import { contourFillBands } from '../contour-fill-bands.js';
import { trailRouteMap } from '../trail-route-map.js';

// Batch 193 — maps-terrain +12 (static) (epic pgen#2960)
export const basic193: PatternGenerator[] = [
  contourSurveyLines,
  bathyDepthSounding,
  streetBlockGrid,
  braidedRiverNet,
  reliefHachureShade,
  hillshadeCastGlow,
  parcelPlatMap,
  elevationTintBands,
  ridgelineCrestNet,
  watershedBasinNet,
  contourFillBands,
  trailRouteMap,
];
