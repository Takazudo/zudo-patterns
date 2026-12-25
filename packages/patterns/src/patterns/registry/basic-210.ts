import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { kasuriFlicker } from '../kasuri-flicker.js';
import { kasumiDrift } from '../kasumi-drift.js';
import { kumoNagare } from '../kumo-nagare.js';
import { suhamaTide } from '../suhama-tide.js';
import { yukiwaSpin } from '../yukiwa-spin.js';
import { shiboriRipple } from '../shibori-ripple.js';

// Batch 204 — japanese-manga +6 (animated) (epic pgen#3027)
export const basic210: PatternGenerator[] = [
  kasuriFlicker,
  kasumiDrift,
  kumoNagare,
  suhamaTide,
  yukiwaSpin,
  shiboriRipple,
];
