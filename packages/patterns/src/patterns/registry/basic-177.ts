import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { bishamonKoushi } from '../bishamon-koushi.js';
import { chidori } from '../chidori.js';
import { fundoTsunagi } from '../fundo-tsunagi.js';
import { genjiguruma } from '../genjiguruma.js';
import { ichimatsuStagger } from '../ichimatsu-stagger.js';
import { igeta } from '../igeta.js';
import { kanzeMizu } from '../kanze-mizu.js';
import { kosho } from '../kosho.js';
import { mokkou } from '../mokkou.js';
import { screenFlashBurst } from '../screen-flash-burst.js';
import { tachiwaki } from '../tachiwaki.js';
import { wachigai } from '../wachigai.js';

// Batch 177 — japanese-manga static pack (pgen#2990): 12 traditional Japanese crest /
// lattice / wave motifs plus a manga screen-flash burst.
export const basic177: PatternGenerator[] = [
  bishamonKoushi,
  chidori,
  fundoTsunagi,
  genjiguruma,
  ichimatsuStagger,
  igeta,
  kanzeMizu,
  kosho,
  mokkou,
  screenFlashBurst,
  tachiwaki,
  wachigai,
];
