import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { reliefRipples } from '../relief-ripples.js';
import { reliefDunes } from '../relief-dunes.js';
import { reliefQuilt } from '../relief-quilt.js';
import { reliefCobble } from '../relief-cobble.js';
import { reliefNoiseTerrain } from '../relief-noise-terrain.js';

// Batch 33 — relief / heightfield emboss (epic pgen#2637). Heightfields lit as 3D
// relief via finite-difference normals (ripples/dunes/quilt/cobble/terrain).
export const basic33: PatternGenerator[] = [
  reliefRipples,
  reliefDunes,
  reliefQuilt,
  reliefCobble,
  reliefNoiseTerrain,
];
