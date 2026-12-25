import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { scallops } from '../scallops.js';
import { wavyLines } from '../wavy-lines.js';
import { wavyBands } from '../wavy-bands.js';
import { arches } from '../arches.js';
import { ricRac } from '../ric-rac.js';
import { clamshellOutline } from '../clamshell-outline.js';
import { scallopEdge } from '../scallop-edge.js';
import { waveDots } from '../wave-dots.js';

/** Batch 08 — Scallops & clean-wave patterns. Wired into the registry by the manager. */
export const basic08: PatternGenerator[] = [
  scallops,
  wavyLines,
  wavyBands,
  arches,
  ricRac,
  clamshellOutline,
  scallopEdge,
  waveDots,
];
