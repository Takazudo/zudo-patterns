import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { bauhausShapeShuffle } from '../bauhaus-shape-shuffle.js';
import { memphisBounceBlocks } from '../memphis-bounce-blocks.js';
import { decoFanSweep } from '../deco-fan-sweep.js';
import { destijlBlockSlide } from '../destijl-block-slide.js';
import { popartDotPulse } from '../popart-dot-pulse.js';
import { retroSunraySpin } from '../retro-sunray-spin.js';
import { constructivistRotate } from '../constructivist-rotate.js';
import { vaporwaveDrift } from '../vaporwave-drift.js';

// Batch 190 — art-movements-retro +8 (animated) (epic pgen#2960)
export const basic190: PatternGenerator[] = [
  bauhausShapeShuffle,
  memphisBounceBlocks,
  decoFanSweep,
  destijlBlockSlide,
  popartDotPulse,
  retroSunraySpin,
  constructivistRotate,
  vaporwaveDrift,
];
