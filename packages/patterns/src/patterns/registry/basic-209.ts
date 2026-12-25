import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { tokusaSway } from '../tokusa-sway.js';
import { sameKomonPulse } from '../same-komon-pulse.js';
import { kanokoBreathe } from '../kanoko-breathe.js';
import { kuginukiShift } from '../kuginuki-shift.js';
import { ajiroWeaveShift } from '../ajiro-weave-shift.js';
import { higakiDrift } from '../higaki-drift.js';
import { musubiCinch } from '../musubi-cinch.js';
import { tamaGlow } from '../tama-glow.js';

// Batch 203 — japanese-manga +8 (animated) (epic pgen#3027)
export const basic209: PatternGenerator[] = [
  tokusaSway,
  sameKomonPulse,
  kanokoBreathe,
  kuginukiShift,
  ajiroWeaveShift,
  higakiDrift,
  musubiCinch,
  tamaGlow,
];
