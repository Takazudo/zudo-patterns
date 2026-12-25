import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { flowingNoiseDrift } from '../flowing-noise-drift.js';
import { marbleVeinFlow } from '../marble-vein-flow.js';

// Batch 82 — Noise, Flow & Marble family ANIMATED gap-fill (epic pgen#2808). Patterns added in Wave 2.
export const basic82: PatternGenerator[] = [flowingNoiseDrift, marbleVeinFlow];
