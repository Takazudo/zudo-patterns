import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { eInkRefreshFront } from '../e-ink-refresh-front.js';
import { flipDotRippleWall } from '../flip-dot-ripple-wall.js';
import { subpixelMoireScreen } from '../subpixel-moire-screen.js';
import { thermalPrinterGhostRoll } from '../thermal-printer-ghost-roll.js';

/** Display and print-system originals for Shader-Inspired Patterns 40, issue pgen#4981. */
export const shaderInspired40B06: PatternGenerator[] = [
  subpixelMoireScreen,
  thermalPrinterGhostRoll,
  flipDotRippleWall,
  eInkRefreshFront,
];
