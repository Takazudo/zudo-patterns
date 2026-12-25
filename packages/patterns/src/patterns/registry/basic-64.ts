import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { conicGradientSpin } from '../conic-gradient-spin.js';
import { auroraWash } from '../aurora-wash.js';
import { breathingVignette } from '../breathing-vignette.js';
import { lightLeakDrift } from '../light-leak-drift.js';
import { bokehDrift } from '../bokeh-drift.js';
import { gradientHueCycle } from '../gradient-hue-cycle.js';
import { pulsingRadialGlow } from '../pulsing-radial-glow.js';
import { colorTemperatureShift } from '../color-temperature-shift.js';
import { driftingDuotone } from '../drifting-duotone.js';

// Batch 64 — Foundations family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic64: PatternGenerator[] = [
  conicGradientSpin,
  auroraWash,
  breathingVignette,
  lightLeakDrift,
  bokehDrift,
  gradientHueCycle,
  pulsingRadialGlow,
  colorTemperatureShift,
  driftingDuotone,
];
