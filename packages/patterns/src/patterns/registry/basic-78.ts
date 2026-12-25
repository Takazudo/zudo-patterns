import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { weaveShuttlePass } from '../weave-shuttle-pass.js';
import { weaveShimmerSweep } from '../weave-shimmer-sweep.js';
import { threadColorCycle } from '../thread-color-cycle.js';
import { knitStitchMarch } from '../knit-stitch-march.js';
import { fabricRippleWave } from '../fabric-ripple-wave.js';
import { satinSheenGlide } from '../satin-sheen-glide.js';
import { loomBuildUp } from '../loom-build-up.js';
import { tartanShiftGlow } from '../tartan-shift-glow.js';
import { basketWeavePulse } from '../basket-weave-pulse.js';
import { herringboneDrift } from '../herringbone-drift.js';

// Batch 78 — Textiles & Weaves family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic78: PatternGenerator[] = [
  weaveShuttlePass,
  weaveShimmerSweep,
  threadColorCycle,
  knitStitchMarch,
  fabricRippleWave,
  satinSheenGlide,
  loomBuildUp,
  tartanShiftGlow,
  basketWeavePulse,
  herringboneDrift,
];
