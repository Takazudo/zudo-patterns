import { performance } from 'node:perf_hooks';
import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import { createRandom, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { fourBarCouplerAtlas } from '../four-bar-coupler-atlas.js';
import { tetrapodBreakwaterScatter } from '../tetrapod-breakwater-scatter.js';
import { jammingForceChainPack } from '../jamming-force-chain-pack.js';
import { saffmanTaylorFingering } from '../saffman-taylor-fingering.js';
import { pentominoExactCover } from '../pentomino-exact-cover.js';
import { STUB_SCHEME } from './_smoke-utils.js';

const HEAVY_PATTERNS: readonly PatternGenerator[] = [
  fourBarCouplerAtlas,
  tetrapodBreakwaterScatter,
  jammingForceChainPack,
  saffmanTaylorFingering,
  pentominoExactCover,
];

function render1200(pattern: PatternGenerator): void {
  const canvas = createCanvas(1200, 1200);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  pattern.generate(ctx, {
    width: 1200,
    height: 1200,
    rand: createRandom(42),
    colorScheme: STUB_SCHEME,
  });
}

describe('Static Patterns 20 II heavy-render budget (#4202)', () => {
  for (const pattern of HEAVY_PATTERNS) {
    it(`${pattern.name} has a three-run 1200x1200 median below 2s`, () => {
      // One deliberately unmeasured warmup keeps module/canvas initialization
      // out of the three samples used by the acceptance threshold.
      render1200(pattern);

      const durations: number[] = [];
      for (let run = 0; run < 3; run += 1) {
        const started = performance.now();
        render1200(pattern);
        durations.push(performance.now() - started);
      }
      durations.sort((a, b) => a - b);
      const median = durations[1];
      console.info(`${pattern.name}: median=${median.toFixed(2)}ms samples=${durations.map((value) => value.toFixed(2)).join(',')}`);
      expect(median).toBeLessThan(2_000);
    }, 15_000);
  }
});
