import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { pinstripeWeave } from '../pinstripe-weave.js';
import { taperedStripeFan } from '../tapered-stripe-fan.js';
import { groupedStripeClusters } from '../grouped-stripe-clusters.js';
import { dashedStripeRows } from '../dashed-stripe-rows.js';
import { candyCaneStripes } from '../candy-cane-stripes.js';
import { ribbonFoldBands } from '../ribbon-fold-bands.js';
import { flutedColumnRelief } from '../fluted-column-relief.js';
import { barcodeBandRuns } from '../barcode-band-runs.js';
import { awningStripeCanopy } from '../awning-stripe-canopy.js';
import { combToothRows } from '../comb-tooth-rows.js';
import { morseLineRuns } from '../morse-line-runs.js';
import { pinstripeDoubleRule } from '../pinstripe-double-rule.js';

// Batch 132 — Stripes & Lines +12 (static), epic pgen#2937: pinstripes, tapered /
// grouped / dashed / candy stripes, ribbon folds, fluted columns, barcode bands,
// awning stripes, comb teeth, morse-style line runs.
export const basic132: PatternGenerator[] = [
  pinstripeWeave,
  taperedStripeFan,
  groupedStripeClusters,
  dashedStripeRows,
  candyCaneStripes,
  ribbonFoldBands,
  flutedColumnRelief,
  barcodeBandRuns,
  awningStripeCanopy,
  combToothRows,
  morseLineRuns,
  pinstripeDoubleRule,
];
