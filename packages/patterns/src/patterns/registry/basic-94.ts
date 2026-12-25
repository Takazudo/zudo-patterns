import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { tracePulseFlow } from '../trace-pulse-flow.js';
import { blinkingNodeGrid } from '../blinking-node-grid.js';
import { packetBurstMesh } from '../packet-burst-mesh.js';
import { scanlineSweepCircuit } from '../scanline-sweep-circuit.js';
import { datarainStream } from '../datarain-stream.js';
import { busTrafficLanes } from '../bus-traffic-lanes.js';
import { signalRippleNetwork } from '../signal-ripple-network.js';
import { routerHopPulse } from '../router-hop-pulse.js';
import { bitShiftRegister } from '../bit-shift-register.js';
import { chipClockPulse } from '../chip-clock-pulse.js';

// Batch 94 — Circuits & Networks family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic94: PatternGenerator[] = [
  tracePulseFlow,
  blinkingNodeGrid,
  packetBurstMesh,
  scanlineSweepCircuit,
  datarainStream,
  busTrafficLanes,
  signalRippleNetwork,
  routerHopPulse,
  bitShiftRegister,
  chipClockPulse,
];
