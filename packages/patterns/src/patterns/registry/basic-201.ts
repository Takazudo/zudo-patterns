import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { sameKomon } from '../same-komon.js';
import { kanokoShibori } from '../kanoko-shibori.js';
import { mitsudomoe } from '../mitsudomoe.js';
import { kiriMon } from '../kiri-mon.js';
import { umeKomon } from '../ume-komon.js';
import { matsuba } from '../matsuba.js';
import { yoshiwaraTsunagi } from '../yoshiwara-tsunagi.js';
import { sakuraKomon } from '../sakura-komon.js';
import { manjiTsunagi } from '../manji-tsunagi.js';
import { sasaBamboo } from '../sasa-bamboo.js';

// Batch 201 — Asian Pattern Pack: japanese-manga +10 static
export const basic201: PatternGenerator[] = [
  sameKomon,
  kanokoShibori,
  mitsudomoe,
  kiriMon,
  umeKomon,
  matsuba,
  yoshiwaraTsunagi,
  sakuraKomon,
  manjiTsunagi,
  sasaBamboo,
];
