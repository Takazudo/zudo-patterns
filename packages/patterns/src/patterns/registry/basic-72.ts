import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';

import { sonarPingRings } from '../sonar-ping-rings.js';
import { pulsingCircleGrid } from '../pulsing-circle-grid.js';
import { orbitingDotRing } from '../orbiting-dot-ring.js';
import { concentricRipplePulse } from '../concentric-ripple-pulse.js';
import { rotatingArcSegments } from '../rotating-arc-segments.js';
import { breathingBubbleField } from '../breathing-bubble-field.js';
import { ringInterferenceDrift } from '../ring-interference-drift.js';
import { spiralDotSwirl } from '../spiral-dot-swirl.js';

// Batch 72 — Circles & Rings family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic72: PatternGenerator[] = [
  sonarPingRings,
  pulsingCircleGrid,
  orbitingDotRing,
  concentricRipplePulse,
  rotatingArcSegments,
  breathingBubbleField,
  ringInterferenceDrift,
  spiralDotSwirl,
];
