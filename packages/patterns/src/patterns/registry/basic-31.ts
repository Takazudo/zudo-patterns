import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { retroGridFloor } from '../retro-grid-floor.js';
import { retroGridRoom } from '../retro-grid-room.js';
import { retroRoad } from '../retro-road.js';
import { retroSunGrid } from '../retro-sun-grid.js';
import { retroDotPerspective } from '../retro-dot-perspective.js';

// Batch 31 — synthwave perspective grids (epic pgen#2637). Neon perspective-projected
// floor/room/road/sun/dot grids scrolling to a horizon.
export const basic31: PatternGenerator[] = [
  retroGridFloor,
  retroGridRoom,
  retroRoad,
  retroSunGrid,
  retroDotPerspective,
];
