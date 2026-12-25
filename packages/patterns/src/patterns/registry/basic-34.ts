import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { wireCubeSpin } from '../wire-cube-spin.js';
import { wireOctahedron } from '../wire-octahedron.js';
import { wireIcosa } from '../wire-icosa.js';
import { wireRingsSaturn } from '../wire-rings-saturn.js';
import { wireOrbitCubes } from '../wire-orbit-cubes.js';

// Batch 34 — wireframe projected solids (epic pgen#2637). 3D polyhedra/rings rotated,
// perspective-projected, edges drawn via line SDF, tiled as wallpaper.
export const basic34: PatternGenerator[] = [
  wireCubeSpin,
  wireOctahedron,
  wireIcosa,
  wireRingsSaturn,
  wireOrbitCubes,
];
