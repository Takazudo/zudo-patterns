import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { isoCubeWaveRoll } from '../iso-cube-wave-roll.js';
import { wireSolidTumble } from '../wire-solid-tumble.js';
import { depthTunnelRibbed } from '../depth-tunnel-ribbed.js';
import { retroGridDrive } from '../retro-grid-drive.js';
import { orbitCubeSwarm } from '../orbit-cube-swarm.js';
import { parallaxLayerScroll } from '../parallax-layer-scroll.js';
import { reliefRippleRoll } from '../relief-ripple-roll.js';
import { tubeWeaveFlow } from '../tube-weave-flow.js';

// basic-174 — three-d-dimensional +8 (animated CPU↔GPU twins)
export const basic174: PatternGenerator[] = [
  isoCubeWaveRoll,
  wireSolidTumble,
  depthTunnelRibbed,
  retroGridDrive,
  orbitCubeSwarm,
  parallaxLayerScroll,
  reliefRippleRoll,
  tubeWeaveFlow,
];
