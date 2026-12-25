import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { latticeScanbeamSweep } from '../lattice-scanbeam-sweep.js';
import { meshGridBreathPulse } from '../mesh-grid-breath-pulse.js';
import { latticeNodeFlashPulse } from '../lattice-node-flash-pulse.js';
import { latticeRippleUndulate } from '../lattice-ripple-undulate.js';
import { gridGlintShimmerWave } from '../grid-glint-shimmer-wave.js';
import { latticeTraceReveal } from '../lattice-trace-reveal.js';
import { latticeDashMarquee } from '../lattice-dash-marquee.js';
import { gridWipeFadeSweep } from '../grid-wipe-fade-sweep.js';

/**
 * basic-144 — grids-lattices +8 (animated). Eight CPU↔GPU twin animated
 * Grids & Lattices patterns (pgen#2942): a scan-beam over a grid, a breathing
 * mesh, pulsing intersections, a rippling lattice wave, a diagonal grid
 * shimmer, a draw-on lattice reveal, a marching dash marquee and a
 * sweep-fade colour wipe.
 */
export const basic144: PatternGenerator[] = [
  latticeScanbeamSweep,
  meshGridBreathPulse,
  latticeNodeFlashPulse,
  latticeRippleUndulate,
  gridGlintShimmerWave,
  latticeTraceReveal,
  latticeDashMarquee,
  gridWipeFadeSweep,
];
