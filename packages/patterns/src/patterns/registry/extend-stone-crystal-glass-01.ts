// extend-2 — stone-crystal-glass +2 (static)
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { obsidianConchoidalFracture } from '../obsidian-conchoidal-fracture.js';
import { tourmalineCrossSection } from '../tourmaline-cross-section.js';

export const extendStoneCrystalGlass01: PatternGenerator[] = [
  obsidianConchoidalFracture,
  tourmalineCrossSection,
];
