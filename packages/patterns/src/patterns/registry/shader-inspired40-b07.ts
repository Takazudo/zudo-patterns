import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { codecMotionVectorBlocks } from '../codec-motion-vector-blocks.js';
import { stereographicCircleNet } from '../stereographic-circle-net.js';
import { venetianSlatDepthWave } from '../venetian-slat-depth-wave.js';
import { zipperColorExchange } from '../zipper-color-exchange.js';

/** Encoded and kinetic geometry originals for Shader-Inspired Patterns 40, issue pgen#4982. */
export const shaderInspired40B07: PatternGenerator[] = [
  codecMotionVectorBlocks,
  stereographicCircleNet,
  zipperColorExchange,
  venetianSlatDepthWave,
];
