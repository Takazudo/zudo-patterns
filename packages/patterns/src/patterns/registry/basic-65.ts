import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { barberPole } from '../barber-pole.js';
import { marchingAnts } from '../marching-ants.js';
import { waveDisplacedLines } from '../wave-displaced-lines.js';
import { breathingPinstripe } from '../breathing-pinstripe.js';
import { sweepingGradientBands } from '../sweeping-gradient-bands.js';
import { tickerScroll } from '../ticker-scroll.js';
import { shimmerSweep } from '../shimmer-sweep.js';
import { accordionSpacing } from '../accordion-spacing.js';
import { travelingDashes } from '../traveling-dashes.js';

// Batch 65 — Stripes & Lines family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic65: PatternGenerator[] = [
  barberPole,
  marchingAnts,
  waveDisplacedLines,
  breathingPinstripe,
  sweepingGradientBands,
  tickerScroll,
  shimmerSweep,
  accordionSpacing,
  travelingDashes,
];
