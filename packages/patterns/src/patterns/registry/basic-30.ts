import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { depthTunnelRound } from '../depth-tunnel-round.js';
import { depthTunnelSquare } from '../depth-tunnel-square.js';
import { depthTunnelHex } from '../depth-tunnel-hex.js';
import { depthTunnelStar } from '../depth-tunnel-star.js';
import { depthTunnelTwist } from '../depth-tunnel-twist.js';

// Batch 30 — 3D depth tunnels (epic pgen#2637). Animated pseudo-3D tunnels: polar/
// Chebyshev/hex/star cross-sections rushing forward, depth-scrolled bands.
export const basic30: PatternGenerator[] = [
  depthTunnelRound,
  depthTunnelSquare,
  depthTunnelHex,
  depthTunnelStar,
  depthTunnelTwist,
];
