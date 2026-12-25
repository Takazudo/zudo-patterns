import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { parallaxDots } from '../parallax-dots.js';
import { parallaxHex } from '../parallax-hex.js';
import { parallaxRibbons } from '../parallax-ribbons.js';
import { parallaxConfetti } from '../parallax-confetti.js';
import { parallaxStarcubes } from '../parallax-starcubes.js';

// Batch 37 — parallax depth layers (epic pgen#2637). Multiple depth layers scrolling
// at parallax rates with depth fog (dots / hex / ribbons / confetti / star-cubes).
export const basic37: PatternGenerator[] = [
  parallaxDots,
  parallaxHex,
  parallaxRibbons,
  parallaxConfetti,
  parallaxStarcubes,
];
