import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { kineticOpWaves } from '../kinetic-op-waves.js';
import { memphisSlide } from '../memphis-slide.js';
import { glitchFlickerBlocks } from '../glitch-flicker-blocks.js';
import { scanlineDrift } from '../scanline-drift.js';
import { colorBlocksShuffle } from '../color-blocks-shuffle.js';
import { retroSunPulse } from '../retro-sun-pulse.js';
import { vaporwaveScroll } from '../vaporwave-scroll.js';
import { bauhausOrbit } from '../bauhaus-orbit.js';
import { futuristSpeedSweep } from '../futurist-speed-sweep.js';

// Batch 91 — Art Movements & Retro family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic91: PatternGenerator[] = [
  kineticOpWaves,
  memphisSlide,
  glitchFlickerBlocks,
  scanlineDrift,
  colorBlocksShuffle,
  retroSunPulse,
  vaporwaveScroll,
  bauhausOrbit,
  futuristSpeedSweep,
];
