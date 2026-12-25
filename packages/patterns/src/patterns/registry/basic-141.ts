import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { nebulaDriftHaze } from '../nebula-drift-haze.js';
import { twilightBandShift } from '../twilight-band-shift.js';
import { radialPulseBloom } from '../radial-pulse-bloom.js';
import { hueCycleWash } from '../hue-cycle-wash.js';
import { auroraRibbonDrift } from '../aurora-ribbon-drift.js';
import { bokehLanternDrift } from '../bokeh-lantern-drift.js';
import { edgeLightSweep } from '../edge-light-sweep.js';
import { prismTintGlow } from '../prism-tint-glow.js';

/**
 * basic-141 — foundations +8 (animated). Eight CPU↔GPU twin animated
 * Foundations patterns (pgen#2936): drifting gradients, aurora washes, breathing
 * glows, hue cycles, pulsing glows, bokeh drift, light-leak drift and
 * temperature shifts.
 */
export const basic141: PatternGenerator[] = [
  nebulaDriftHaze,
  twilightBandShift,
  radialPulseBloom,
  hueCycleWash,
  auroraRibbonDrift,
  bokehLanternDrift,
  edgeLightSweep,
  prismTintGlow,
];
