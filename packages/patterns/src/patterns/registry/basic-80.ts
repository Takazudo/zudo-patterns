import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { spirographDrawOn } from '../spirograph-draw-on.js';
import { roseCurveSpin } from '../rose-curve-spin.js';
import { curveRunner } from '../curve-runner.js';
import { lissajousPhaseDrift } from '../lissajous-phase-drift.js';
import { epicycloidBreathe } from '../epicycloid-breathe.js';
import { harmonographHueCycle } from '../harmonograph-hue-cycle.js';
import { maurerRoseWalk } from '../maurer-rose-walk.js';

// Batch 80 — Curves & Spirographs family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic80: PatternGenerator[] = [
  spirographDrawOn,
  roseCurveSpin,
  curveRunner,
  lissajousPhaseDrift,
  epicycloidBreathe,
  harmonographHueCycle,
  maurerRoseWalk,
];
