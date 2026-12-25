// Batch 261 — foundations +8 (animated) (epic pgen#2934 salvage — distinct 'extra' patterns, renumbered from 217 (orig 130))
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { gradientDriftSweep } from '../gradient-drift-sweep.js';
import { auroraWashFlow } from '../aurora-wash-flow.js';
import { vignetteBreathPulse } from '../vignette-breath-pulse.js';
import { hueDriftWash } from '../hue-drift-wash.js';
import { glowPulseBloom } from '../glow-pulse-bloom.js';
import { bokehDriftField } from '../bokeh-drift-field.js';
import { lightLeakSweep } from '../light-leak-sweep.js';
import { temperatureShiftWash } from '../temperature-shift-wash.js';

export const basic261: PatternGenerator[] = [
  gradientDriftSweep,
  auroraWashFlow,
  vignetteBreathPulse,
  hueDriftWash,
  glowPulseBloom,
  bokehDriftField,
  lightLeakSweep,
  temperatureShiftWash,
];
