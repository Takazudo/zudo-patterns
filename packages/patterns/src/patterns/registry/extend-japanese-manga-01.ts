import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { kasuriIkat } from '../kasuri-ikat.js';
import { mameshibori } from '../mameshibori.js';

// extend-2 (japanese-manga) — 2 new STATIC patterns for the Japanese & Manga family.
export const extendJapaneseManga01: PatternGenerator[] = [
  kasuriIkat,
  mameshibori,
];
