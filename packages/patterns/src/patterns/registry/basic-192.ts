import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { orbitalElectronSpin } from '../orbital-electron-spin.js';
import { contourLineMorph } from '../contour-line-morph.js';
import { vectorFieldFlow } from '../vector-field-flow.js';
import { waveformScroll } from '../waveform-scroll.js';
import { oscilloscopeTrace } from '../oscilloscope-trace.js';
import { latticeVibration } from '../lattice-vibration.js';
import { signalPulse } from '../signal-pulse.js';
import { isobarSweep } from '../isobar-sweep.js';

// Batch 192 — science-diagrams +8 (animated) (epic pgen#2960)
export const basic192: PatternGenerator[] = [
  orbitalElectronSpin,
  contourLineMorph,
  vectorFieldFlow,
  waveformScroll,
  oscilloscopeTrace,
  latticeVibration,
  signalPulse,
  isobarSweep,
];
