import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { flowingVectorField } from '../flowing-vector-field.js';
import { waveInterferencePulse } from '../wave-interference-pulse.js';
import { oscilloscopePulse } from '../oscilloscope-pulse.js';
import { scrollingHistogram } from '../scrolling-histogram.js';
import { sweepingRadar } from '../sweeping-radar.js';
import { phasePortraitFlow } from '../phase-portrait-flow.js';
import { streamlineDrift } from '../streamline-drift.js';
import { pendulumArray } from '../pendulum-array.js';
import { seismographTrace } from '../seismograph-trace.js';

// Batch 92 — Science & Diagrams family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic92: PatternGenerator[] = [
  flowingVectorField,
  waveInterferencePulse,
  oscilloscopePulse,
  scrollingHistogram,
  sweepingRadar,
  phasePortraitFlow,
  streamlineDrift,
  pendulumArray,
  seismographTrace,
];
