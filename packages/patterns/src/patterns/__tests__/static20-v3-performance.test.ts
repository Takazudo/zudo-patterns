import { performance } from 'node:perf_hooks';
import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import { createRandom, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { deadEndPruningMaze } from '../dead-end-pruning-maze.js';
import { loomDrawdownDraft } from '../loom-drawdown-draft.js';
import { relayLadderLogic } from '../relay-ladder-logic.js';
import { stencilBridgeLetterforms } from '../stencil-bridge-letterforms.js';
import { weairePhelanCellAtlas } from '../weaire-phelan-cell-atlas.js';
import { STUB_SCHEME } from './_smoke-utils.js';

const HEAVY_PATTERNS: readonly PatternGenerator[] = [
  deadEndPruningMaze, loomDrawdownDraft, relayLadderLogic, stencilBridgeLetterforms, weairePhelanCellAtlas,
];

function render1200(pattern: PatternGenerator): void {
  const canvas = createCanvas(1200, 1200);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  pattern.generate(ctx, { width: 1200, height: 1200, rand: createRandom(42), colorScheme: STUB_SCHEME });
}

describe('Static Patterns 20 III heavy-render budget (#4224)', () => {
  for (const pattern of HEAVY_PATTERNS) {
    it(`${pattern.name} has a three-run 1200x1200 median below 2s`, () => {
      render1200(pattern);
      const durations: number[] = [];
      for (let run = 0; run < 3; run += 1) {
        const started = performance.now();
        render1200(pattern);
        durations.push(performance.now() - started);
      }
      durations.sort((a, b) => a - b);
      expect(durations[1]).toBeLessThan(2_000);
    }, 15_000);
  }
});
