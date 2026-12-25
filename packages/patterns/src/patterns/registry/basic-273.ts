// Batch 273 — circles-rings +6 (static)
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { gearCogRingGrid } from '../gear-cog-ring-grid.js';
import { eclipseCrescentDiscGrid } from '../eclipse-crescent-disc-grid.js';
import { quarteredRingPinwheel } from '../quartered-ring-pinwheel.js';
import { radialSpokeWheelGrid } from '../radial-spoke-wheel-grid.js';
import { vesicaLensCircleMesh } from '../vesica-lens-circle-mesh.js';
import { pegHoleRingBoard } from '../peg-hole-ring-board.js';

export const basic273: PatternGenerator[] = [
  gearCogRingGrid,
  eclipseCrescentDiscGrid,
  quarteredRingPinwheel,
  radialSpokeWheelGrid,
  vesicaLensCircleMesh,
  pegHoleRingBoard,
];
