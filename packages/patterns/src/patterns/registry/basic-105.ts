import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { radarSweepBlip } from '../radar-sweep-blip.js';
import { pulseWaveCircleGrid } from '../pulse-wave-circle-grid.js';
import { orbitingSatelliteDots } from '../orbiting-satellite-dots.js';
import { rippleEchoRings } from '../ripple-echo-rings.js';
import { rotatingSegmentDial } from '../rotating-segment-dial.js';
import { breathingBubbleCluster } from '../breathing-bubble-cluster.js';
import { ringMoireDrift } from '../ring-moire-drift.js';
import { dotVortexSpiral } from '../dot-vortex-spiral.js';

// Batch 105 — Circles & Rings family ANIMATED parity-to-30. Theme: circle grids,
// concentric rings, dots, bubbles, targets, donuts.
export const basic105: PatternGenerator[] = [
  radarSweepBlip,
  pulseWaveCircleGrid,
  orbitingSatelliteDots,
  rippleEchoRings,
  rotatingSegmentDial,
  breathingBubbleCluster,
  ringMoireDrift,
  dotVortexSpiral,
];
