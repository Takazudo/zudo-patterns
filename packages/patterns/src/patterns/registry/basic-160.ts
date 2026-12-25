import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { loomShuttleGlidePass } from '../loom-shuttle-glide-pass.js';
import { warpShimmerSweepSheen } from '../warp-shimmer-sweep-sheen.js';
import { fiberThreadSpectrumCycle } from '../fiber-thread-spectrum-cycle.js';
import { purlStitchMarchStep } from '../purl-stitch-march-step.js';
import { textileRippleBillowWave } from '../textile-ripple-billow-wave.js';
import { charmeuseSatinSheenGlide } from '../charmeuse-satin-sheen-glide.js';
import { heddleLoomBuildUp } from '../heddle-loom-build-up.js';
import { rattanBasketWeavePulse } from '../rattan-basket-weave-pulse.js';

// Batch 160 — Structure +20 (epic pgen#2956): Textiles & Weaves +8 (animated).
export const basic160: PatternGenerator[] = [
  loomShuttleGlidePass,
  warpShimmerSweepSheen,
  fiberThreadSpectrumCycle,
  purlStitchMarchStep,
  textileRippleBillowWave,
  charmeuseSatinSheenGlide,
  heddleLoomBuildUp,
  rattanBasketWeavePulse,
];
