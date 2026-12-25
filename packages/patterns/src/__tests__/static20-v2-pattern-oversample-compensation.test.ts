import { describe, expect, it } from 'vitest';
import { getGranularityParamKey, getOversampleCompensation, hasExplicitOversampleCompensation, OVERSAMPLE_DIV, OVERSAMPLE_MUL, OVERSAMPLE_NONE, type OversampleCompensation } from '../oversample.js';

const EXPECTED: ReadonlyArray<readonly [
  slug: string,
  granularityKey: string,
  compensation: OversampleCompensation,
]> = [
  ['astrolabe-rete-plate', 'granularity', OVERSAMPLE_MUL],
  ['nomogram-calibrated-scales', 'granularity', OVERSAMPLE_MUL],
  ['four-bar-coupler-atlas', 'granularity', OVERSAMPLE_MUL],
  ['portolan-rhumb-chart', 'granularity', OVERSAMPLE_MUL],
  ['railway-switchyard-plan', 'granularity', OVERSAMPLE_MUL],
  ['honeycomb-smocking-relief', 'granularity', OVERSAMPLE_NONE],
  ['cuneiform-wedge-impressions', 'granularity', OVERSAMPLE_NONE],
  ['tetrapod-breakwater-scatter', 'granularity', OVERSAMPLE_MUL],
  ['jamming-force-chain-pack', 'granularity', OVERSAMPLE_MUL],
  ['shark-denticle-microtexture', 'granularity', OVERSAMPLE_NONE],
  ['reciprocal-frame-lattice', 'granularity', OVERSAMPLE_DIV],
  ['saffman-taylor-fingering', 'granularity', OVERSAMPLE_MUL],
  ['schlieren-shock-cells', 'granularity', OVERSAMPLE_MUL],
  ['breeze-block-shadow-screen', 'granularity', OVERSAMPLE_MUL],
  ['split-flap-board-mosaic', 'granularity', OVERSAMPLE_MUL],
  ['pentomino-exact-cover', 'granularity', OVERSAMPLE_MUL],
  ['pianola-roll-perforations', 'granularity', OVERSAMPLE_MUL],
  ['semaphore-signal-field', 'granularity', OVERSAMPLE_MUL],
  ['sewing-pattern-tissue-overlay', 'granularity', OVERSAMPLE_MUL],
  ['torn-poster-layers', 'granularity', OVERSAMPLE_MUL],
];

describe('Static Patterns 20 II oversample classifications (#4202)', () => {
  it('pins exactly the approved 20 keys and explicit compensation directions', () => {
    expect(EXPECTED).toHaveLength(20);
    expect(new Set(EXPECTED.map(([slug]) => slug)).size).toBe(20);

    for (const [slug, granularityKey, compensation] of EXPECTED) {
      expect(getGranularityParamKey(slug), `${slug} granularity key`).toBe(granularityKey);
      expect(hasExplicitOversampleCompensation(slug), `${slug} explicit oversample entry`).toBe(true);
      expect(getOversampleCompensation(slug), `${slug} oversample direction`).toBe(compensation);
    }
  });
});
