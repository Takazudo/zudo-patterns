import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';

import { tessellationColorWave } from '../tessellation-color-wave.js';
import { rotatingTilePinwheel } from '../rotating-tile-pinwheel.js';
import { tessellationBreathingScale } from '../tessellation-breathing-scale.js';
import { tessellationShimmerSweep } from '../tessellation-shimmer-sweep.js';
import { phasonFlipRhombus } from '../phason-flip-rhombus.js';
import { tessellationHueCycle } from '../tessellation-hue-cycle.js';
import { travelingHighlightHexgrid } from '../traveling-highlight-hexgrid.js';
import { cairoPentagonPulse } from '../cairo-pentagon-pulse.js';
import { tessellationRippleRings } from '../tessellation-ripple-rings.js';
import { tessellationTwistVortex } from '../tessellation-twist-vortex.js';

// Batch 74 — Tessellations & Tilings family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic74: PatternGenerator[] = [
  tessellationColorWave,
  rotatingTilePinwheel,
  tessellationBreathingScale,
  tessellationShimmerSweep,
  phasonFlipRhombus,
  tessellationHueCycle,
  travelingHighlightHexgrid,
  cairoPentagonPulse,
  tessellationRippleRings,
  tessellationTwistVortex,
];
