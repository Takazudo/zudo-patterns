/**
 * Basic Patterns Pack (pgen#2314) — registration guard.
 *
 * The 104 clean geometric background patterns are authored as 13 per-family
 * batch files (registry/basic-01..13.ts) and wired into `patternRegistry` by a
 * single index.ts edit. The registry-driven render sweep (two-color-render)
 * SILENTLY SKIPS any pattern that isn't wired, so a dropped batch would not fail
 * a test on its own. These guards make an incomplete wiring fail LOUDLY:
 *
 *  - slug-presence: every one of the 104 catalog slugs is in `patternsByName`.
 *  - batch-aggregation: every pattern exported by each basic-NN batch is present
 *    in `patternRegistry` (catches "batch created but never spread into index").
 */

import { describe, it, expect } from 'vitest';
import { patternRegistry, patternsByName } from '../src/patterns/index.js';
import { basic01 } from '../src/patterns/registry/basic-01.js';
import { basic02 } from '../src/patterns/registry/basic-02.js';
import { basic03 } from '../src/patterns/registry/basic-03.js';
import { basic04 } from '../src/patterns/registry/basic-04.js';
import { basic05 } from '../src/patterns/registry/basic-05.js';
import { basic06 } from '../src/patterns/registry/basic-06.js';
import { basic07 } from '../src/patterns/registry/basic-07.js';
import { basic08 } from '../src/patterns/registry/basic-08.js';
import { basic09 } from '../src/patterns/registry/basic-09.js';
import { basic10 } from '../src/patterns/registry/basic-10.js';
import { basic11 } from '../src/patterns/registry/basic-11.js';
import { basic12 } from '../src/patterns/registry/basic-12.js';
import { basic13 } from '../src/patterns/registry/basic-13.js';

/** The canonical 104 catalog slugs (the source of truth from the pgen#2314 plan). */
const CATALOG_SLUGS = [
  // batch 01 — stripes
  'stripes-horizontal', 'stripes-vertical', 'stripes-diagonal', 'pinstripe',
  'stripes-grouped', 'stripes-tapered', 'stripes-candy', 'stripes-dashed',
  // batch 02 — dots & polka
  'polka-dots', 'polka-dots-offset', 'pin-dots', 'dots-large',
  'dots-ring', 'dots-two-size', 'dots-grid-cross', 'dots-diagonal',
  // batch 03 — grid & lattice
  'grid-square', 'graph-paper', 'windowpane', 'grid-diagonal',
  'crosshatch', 'dotted-grid', 'grid-dash', 'ruled-lines',
  // batch 04 — checks
  'checkerboard', 'gingham', 'buffalo-check', 'harlequin',
  'pixel-check', 'tattersall', 'nested-squares', 'brick-squares',
  // batch 05 — triangles
  'triangles-grid', 'triangles-rows', 'zigzag-triangles', 'bunting',
  'peaks', 'triangles-scattered', 'triangles-nested', 'triangle-stripes',
  // batch 06 — diamonds
  'diamond-grid', 'diamond-lattice', 'diamonds-nested', 'diamonds-offset',
  'diamond-dot', 'lozenge-rows', 'cube-illusion', 'diamond-stripes',
  // batch 07 — zigzag
  'zigzag-lines', 'zigzag-bands', 'sawtooth', 'double-zigzag',
  'zigzag-dotted', 'zigzag-vertical', 'flame-stitch', 'zigzag-thick',
  // batch 08 — scallops & waves
  'scallops', 'wavy-lines', 'wavy-bands', 'arches',
  'ric-rac', 'clamshell-outline', 'scallop-edge', 'wave-dots',
  // batch 09 — crosses & plus
  'plus-grid', 'cross-stitch', 'swiss-cross', 'plus-dot',
  'hashtag-grid', 'ticks', 'plus-scattered', 'x-grid',
  // batch 10 — circles & rings
  'circles-grid', 'circles-concentric', 'rings-interlock', 'bubbles',
  'circle-dot-grid', 'half-circles', 'circle-quarters', 'penny-round',
  // batch 11 — stars & motifs
  'stars-grid', 'stars-scattered', 'hearts-grid', 'quatrefoil',
  'four-point-stars', 'snowflakes-geometric', 'leaves-simple', 'raindrops',
  // batch 12 — confetti & terrazzo
  'confetti', 'terrazzo', 'memphis-shapes', 'sprinkles',
  'squiggles', 'bauhaus-mix', 'corner-triangles', 'speckle-fine',
  // batch 13 — brick & weave
  'brick-wall', 'basketweave', 'subway-tile', 'parquet',
  'weave-plain', 'hexagon-outline', 'tile-offset', 'roof-tiles',
] as const;

const ALL_BATCHES = [
  basic01, basic02, basic03, basic04, basic05, basic06, basic07,
  basic08, basic09, basic10, basic11, basic12, basic13,
];

describe('Basic Patterns Pack (#2314) — registration guard', () => {
  it('defines exactly 104 catalog slugs (8 × 13 families)', () => {
    expect(CATALOG_SLUGS).toHaveLength(104);
    expect(new Set(CATALOG_SLUGS).size).toBe(104);
  });

  it('every catalog slug is registered in patternsByName', () => {
    const missing = CATALOG_SLUGS.filter((slug) => !patternsByName.has(slug));
    expect(missing).toEqual([]);
  });

  it('each of the 13 batches exports exactly 8 patterns', () => {
    for (let i = 0; i < ALL_BATCHES.length; i++) {
      expect(ALL_BATCHES[i]).toHaveLength(8);
    }
  });

  it('every batch pattern is wired into patternRegistry (no created-but-unwired batch)', () => {
    const registryNames = new Set(patternRegistry.map((p) => p.name));
    const unwired: string[] = [];
    for (const batch of ALL_BATCHES) {
      for (const p of batch) {
        if (!registryNames.has(p.name)) unwired.push(p.name);
      }
    }
    expect(unwired).toEqual([]);
  });

  it('registry has grown to at least the baseline (101) + 104 = 205 patterns', () => {
    expect(patternRegistry.length).toBeGreaterThanOrEqual(205);
  });
});
