import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { tubeTruchet } from '../tube-truchet.js';
import { tubeWeave } from '../tube-weave.js';
import { tubeBraid } from '../tube-braid.js';
import { tubeKnot } from '../tube-knot.js';
import { tubePipes } from '../tube-pipes.js';

// Batch 36 — 3D tube weaves (epic pgen#2637). Cylindrically-shaded interlacing tubes
// with over/under depth (truchet / weave / braid / knot / pipes).
export const basic36: PatternGenerator[] = [
  tubeTruchet,
  tubeWeave,
  tubeBraid,
  tubeKnot,
  tubePipes,
];
