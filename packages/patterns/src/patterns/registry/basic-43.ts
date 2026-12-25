import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { interlockingLizards } from '../interlocking-lizards.js';
import { tessellatedBirds } from '../tessellated-birds.js';
import { fishAndFowl } from '../fish-and-fowl.js';
import { angelDevil } from '../angel-devil.js';
import { pegasusGlide } from '../pegasus-glide.js';
import { interlockingHands } from '../interlocking-hands.js';
import { salamanderWhirl } from '../salamander-whirl.js';
import { pegbirdMosaic } from '../pegbird-mosaic.js';
import { butterflyInterlock } from '../butterfly-interlock.js';
import { seahorseTessellation } from '../seahorse-tessellation.js';

// Batch 43 — Escher-style interlocking tessellations (epic pgen#2659, Pattern Pack 200). Filled by the batch-43 impl task.
export const basic43: PatternGenerator[] = [
  interlockingLizards,
  tessellatedBirds,
  fishAndFowl,
  angelDevil,
  pegasusGlide,
  interlockingHands,
  salamanderWhirl,
  pegbirdMosaic,
  butterflyInterlock,
  seahorseTessellation,
];
