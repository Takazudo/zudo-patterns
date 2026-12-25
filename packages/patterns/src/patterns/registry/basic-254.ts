// Batch 254 — grids-lattices +12 (static) (epic pgen#2934 salvage — distinct 'extra' patterns, renumbered from 210 (orig 133))
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { squareGridRule } from '../square-grid-rule.js';
import { graphPaperRuled } from '../graph-paper-ruled.js';
import { windowpaneFrameGrid } from '../windowpane-frame-grid.js';
import { diagonalLatticeCross } from '../diagonal-lattice-cross.js';
import { meshNetScreen } from '../mesh-net-screen.js';
import { dottedNodeGrid } from '../dotted-node-grid.js';
import { wovenLatticeStrips } from '../woven-lattice-strips.js';
import { isometricCubeGrid } from '../isometric-cube-grid.js';
import { brickOffsetGrid } from '../brick-offset-grid.js';
import { nestedSubdivisionGrid } from '../nested-subdivision-grid.js';
import { plusNodeLattice } from '../plus-node-lattice.js';
import { blueprintRuleGrid } from '../blueprint-rule-grid.js';

export const basic254: PatternGenerator[] = [
  squareGridRule,
  graphPaperRuled,
  windowpaneFrameGrid,
  diagonalLatticeCross,
  meshNetScreen,
  dottedNodeGrid,
  wovenLatticeStrips,
  isometricCubeGrid,
  brickOffsetGrid,
  nestedSubdivisionGrid,
  plusNodeLattice,
  blueprintRuleGrid,
];
