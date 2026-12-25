import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { confetti } from '../confetti.js';
import { terrazzo } from '../terrazzo.js';
import { memphisShapes } from '../memphis-shapes.js';
import { sprinkles } from '../sprinkles.js';
import { squiggles } from '../squiggles.js';
import { bauhausMix } from '../bauhaus-mix.js';
import { cornerTriangles } from '../corner-triangles.js';
import { speckleFine } from '../speckle-fine.js';

/**
 * Batch 12 — Confetti / Memphis / Terrazzo scatter family (sub-issue pgen#2326).
 * Wired into `patternRegistry` by the manager in Wave 2 (see epic pgen#2314); this
 * file is intentionally NOT imported by `index.ts` until then.
 */
export const basic12: PatternGenerator[] = [
  confetti,
  terrazzo,
  memphisShapes,
  sprinkles,
  squiggles,
  bauhausMix,
  cornerTriangles,
  speckleFine,
];
