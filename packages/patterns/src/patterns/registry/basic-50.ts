import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { streamlineField } from '../streamline-field.js';
import { phasePortrait } from '../phase-portrait.js';
import { vectorArrows } from '../vector-arrows.js';
import { contourHeatmap } from '../contour-heatmap.js';
import { streamVortices } from '../stream-vortices.js';
import { scatterDensity } from '../scatter-density.js';
import { fieldLines } from '../field-lines.js';
import { histogramSkyline } from '../histogram-skyline.js';
import { voronoiCentroid } from '../voronoi-centroid.js';
import { streamgraph } from '../streamgraph.js';

// Batch 50 — Scientific & data-viz aesthetics (epic pgen#2659, Pattern Pack 200). Filled by the batch-50 impl task.
export const basic50: PatternGenerator[] = [
  streamlineField,
  phasePortrait,
  vectorArrows,
  contourHeatmap,
  streamVortices,
  scatterDensity,
  fieldLines,
  histogramSkyline,
  voronoiCentroid,
  streamgraph,
];
