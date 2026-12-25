import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { tartanSettWeave } from '../tartan-sett-weave.js';
import { ginghamTwinCheck } from '../gingham-twin-check.js';
import { argyleDiamondLattice } from '../argyle-diamond-lattice.js';
import { houndstoothToothGrid } from '../houndstooth-tooth-grid.js';
import { buffaloCheckBlock } from '../buffalo-check-block.js';
import { tattersallThinLineGrid } from '../tattersall-thin-line-grid.js';
import { harlequinDiamondField } from '../harlequin-diamond-field.js';
import { pixelCheckMosaic } from '../pixel-check-mosaic.js';
import { nestedSquareRings } from '../nested-square-rings.js';
import { brickOffsetChecks } from '../brick-offset-checks.js';
import { windowpanePlaidGrid } from '../windowpane-plaid-grid.js';
import { madrasPlaidBlocks } from '../madras-plaid-blocks.js';

// Batch 135 — Checks & Plaids +12 (static), epic pgen#2934: tartan/plaid variants,
// gingham, argyle, houndstooth, buffalo check, tattersall, harlequin, pixel
// check, nested/brick squares, windowpane plaid.
export const basic135: PatternGenerator[] = [
  tartanSettWeave,
  ginghamTwinCheck,
  argyleDiamondLattice,
  houndstoothToothGrid,
  buffaloCheckBlock,
  tattersallThinLineGrid,
  harlequinDiamondField,
  pixelCheckMosaic,
  nestedSquareRings,
  brickOffsetChecks,
  windowpanePlaidGrid,
  madrasPlaidBlocks,
];
