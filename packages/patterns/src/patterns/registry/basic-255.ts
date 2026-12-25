import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { ginghamWovenCheck } from '../gingham-woven-check.js';
import { buffaloCheckBlocks } from '../buffalo-check-blocks.js';
import { tartanSettBands } from '../tartan-sett-bands.js';
import { windowpaneGridLines } from '../windowpane-grid-lines.js';
import { tattersallThinCheck } from '../tattersall-thin-check.js';
import { madrasColorBlock } from '../madras-color-block.js';
import { basketweaveCheckBands } from '../basketweave-check-bands.js';
import { graphRuledCheck } from '../graph-ruled-check.js';
import { shepherdsCheckTwill } from '../shepherds-check-twill.js';
import { overcheckLayeredPlaid } from '../overcheck-layered-plaid.js';
import { pinCheckMicrogrid } from '../pin-check-microgrid.js';
import { glenPrinceCheck } from '../glen-prince-check.js';

// Batch 255 — checks-plaids +12 (static) (epic pgen#2934 salvage — distinct 'extra' patterns, renumbered from 211 (orig 134))
export const basic255: PatternGenerator[] = [
  ginghamWovenCheck,
  buffaloCheckBlocks,
  tartanSettBands,
  windowpaneGridLines,
  tattersallThinCheck,
  madrasColorBlock,
  basketweaveCheckBands,
  graphRuledCheck,
  shepherdsCheckTwill,
  overcheckLayeredPlaid,
  pinCheckMicrogrid,
  glenPrinceCheck,
];
