import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { chladniPlate } from '../chladni-plate.js';
import { rippleTank } from '../ripple-tank.js';
import { standingWave } from '../standing-wave.js';
import { diffractionGrating } from '../diffraction-grating.js';
import { moireWeb } from '../moire-web.js';
import { causticLines } from '../caustic-lines.js';
import { dopplerRipples } from '../doppler-ripples.js';
import { sinePlaid } from '../sine-plaid.js';
import { drumModes } from '../drum-modes.js';
import { beatBands } from '../beat-bands.js';

// Batch 56 — Wave, Chladni & interference (epic pgen#2678, Pattern Pack 200).
export const basic56: PatternGenerator[] = [
  chladniPlate,
  rippleTank,
  standingWave,
  diffractionGrating,
  moireWeb,
  causticLines,
  dopplerRipples,
  sinePlaid,
  drumModes,
  beatBands,
];
