import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { circuitCurrentFlow } from '../circuit-current-flow.js';
import { dataPacketTravel } from '../data-packet-travel.js';
import { nodePulseNetwork } from '../node-pulse-network.js';
import { traceGlowRun } from '../trace-glow-run.js';
import { meshSignalRipple } from '../mesh-signal-ripple.js';
import { busBlinkSequence } from '../bus-blink-sequence.js';
import { dataflowSweep } from '../dataflow-sweep.js';
import { networkBloom } from '../network-bloom.js';

// Batch 196 — circuits-networks +8 (animated) (epic pgen#2960)
export const basic196: PatternGenerator[] = [
  circuitCurrentFlow,
  dataPacketTravel,
  nodePulseNetwork,
  traceGlowRun,
  meshSignalRipple,
  busBlinkSequence,
  dataflowSweep,
  networkBloom,
];
