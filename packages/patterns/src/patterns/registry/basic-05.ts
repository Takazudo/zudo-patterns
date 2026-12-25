import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { trianglesGrid } from '../triangles-grid.js';
import { trianglesRows } from '../triangles-rows.js';
import { zigzagTriangles } from '../zigzag-triangles.js';
import { bunting } from '../bunting.js';
import { peaks } from '../peaks.js';
import { trianglesScattered } from '../triangles-scattered.js';
import { trianglesNested } from '../triangles-nested.js';
import { triangleStripes } from '../triangle-stripes.js';

export const basic05: PatternGenerator[] = [
  trianglesGrid,
  trianglesRows,
  zigzagTriangles,
  bunting,
  peaks,
  trianglesScattered,
  trianglesNested,
  triangleStripes,
];
