import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { floydSteinberg } from '../floyd-steinberg.js';
import { orderedDither } from '../ordered-dither.js';
import { risoMisregister } from '../riso-misregister.js';
import { cmykRosette } from '../cmyk-rosette.js';
import { newsprintHalftone } from '../newsprint-halftone.js';
import { linocutHatch } from '../linocut-hatch.js';
import { screenprintSpots } from '../screenprint-spots.js';
import { gameboyDither } from '../gameboy-dither.js';
import { asciiShade } from '../ascii-shade.js';
import { engravingLines } from '../engraving-lines.js';

// Batch 58 — Retro print, riso & dither families (epic pgen#2659, Pattern Pack 200). Filled by the batch-58 impl task.
export const basic58: PatternGenerator[] = [
  floydSteinberg,
  orderedDither,
  risoMisregister,
  cmykRosette,
  newsprintHalftone,
  linocutHatch,
  screenprintSpots,
  gameboyDither,
  asciiShade,
  engravingLines,
];
