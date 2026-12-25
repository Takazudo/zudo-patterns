import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { asemicHandwritingLines } from '../asemic-handwriting-lines.js';
import { giantLetterCrops } from '../giant-letter-crops.js';
import { modularAlphabetBlocks } from '../modular-alphabet-blocks.js';
import { punctuationParade } from '../punctuation-parade.js';
import { stripedNumeralLines } from '../striped-numeral-lines.js';

export const illustrated50B09: PatternGenerator[] = [
  giantLetterCrops,
  punctuationParade,
  stripedNumeralLines,
  modularAlphabetBlocks,
  asemicHandwritingLines,
];
