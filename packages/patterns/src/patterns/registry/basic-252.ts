import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { pinstripeRows } from '../pinstripe-rows.js';
import { graduatedWidthStripes } from '../graduated-width-stripes.js';
import { candyCaneBands } from '../candy-cane-bands.js';
import { fadeGradientStripes } from '../fade-gradient-stripes.js';
import { ledgerRuleLines } from '../ledger-rule-lines.js';
import { tickingStripeField } from '../ticking-stripe-field.js';
import { awningCanopyStripes } from '../awning-canopy-stripes.js';
import { barcodeScanLines } from '../barcode-scan-lines.js';
import { doubleRuleStripes } from '../double-rule-stripes.js';
import { taperedWedgeStripes } from '../tapered-wedge-stripes.js';
import { dashedRuleLines } from '../dashed-rule-lines.js';
import { hairlineBoldPairs } from '../hairline-bold-pairs.js';

// Batch 252 — stripes-lines +12 (static) (epic pgen#2934 salvage — distinct 'extra' patterns, renumbered from 208 (orig 131))
export const basic252: PatternGenerator[] = [
  pinstripeRows,
  graduatedWidthStripes,
  candyCaneBands,
  fadeGradientStripes,
  ledgerRuleLines,
  tickingStripeField,
  awningCanopyStripes,
  barcodeScanLines,
  doubleRuleStripes,
  taperedWedgeStripes,
  dashedRuleLines,
  hairlineBoldPairs,
];
