import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { paintDripCurtain } from '../paint-drip-curtain.js';
import { paletteKnifeImpasto } from '../palette-knife-impasto.js';
import { scratchArtReveal } from '../scratch-art-reveal.js';
import { sprayStencilLayers } from '../spray-stencil-layers.js';
import { waxResistWash } from '../wax-resist-wash.js';

export const creative50B01: PatternGenerator[] = [
  paletteKnifeImpasto,
  paintDripCurtain,
  scratchArtReveal,
  waxResistWash,
  sprayStencilLayers,
];
