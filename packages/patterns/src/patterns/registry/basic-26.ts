import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { perlinClouds } from '../perlin-clouds.js';
import { turbulenceFog } from '../turbulence-fog.js';
import { cellularTexture } from '../cellular-texture.js';
import { woodGrainFine } from '../wood-grain-fine.js';
import { paperFiber } from '../paper-fiber.js';
import { concreteSpeckle } from '../concrete-speckle.js';
import { staticNoise } from '../static-noise.js';
import { gradientNoiseBands } from '../gradient-noise-bands.js';
import { ridgedNoise } from '../ridged-noise.js';
import { graniteSpeckle } from '../granite-speckle.js';
import { sandDunes } from '../sand-dunes.js';
import { smokeWisps } from '../smoke-wisps.js';

// Batch 26 — noise / texture. fbm clouds, turbulence fog, cellular/Worley
// blotches, fine wood grain, paper fiber, concrete & granite speckle, TV
// static, stepped noise bands, ridged multifractal, sand dunes, smoke wisps.
export const basic26: PatternGenerator[] = [
  perlinClouds,
  turbulenceFog,
  cellularTexture,
  woodGrainFine,
  paperFiber,
  concreteSpeckle,
  staticNoise,
  gradientNoiseBands,
  ridgedNoise,
  graniteSpeckle,
  sandDunes,
  smokeWisps,
];
