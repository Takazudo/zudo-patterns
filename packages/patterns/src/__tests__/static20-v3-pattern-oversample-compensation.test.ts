import { describe, expect, it } from 'vitest';
import { getGranularityParamKey, getOversampleCompensation, hasExplicitOversampleCompensation, OVERSAMPLE_DIV, OVERSAMPLE_MUL } from '../oversample.js';

const EXPECTED = [
  ['varve-core-chronology', OVERSAMPLE_DIV],
  ['microplate-assay-array', OVERSAMPLE_DIV],
  ['loom-drawdown-draft', OVERSAMPLE_DIV],
  ...[
    'opus-reticulatum-wall',
    'dead-end-pruning-maze',
    'monkey-fist-cutaway',
    'tablet-weaving-cards',
    'involute-gear-construction',
    'weaire-phelan-cell-atlas',
    'feather-barbule-zipper',
    'poggendorff-occlusion-grid',
    'tensegrity-prism-array',
    'talking-drum-lacing',
    'tongkonan-facade-panels',
    'rusticated-arch-masonry',
    'phenakistoscope-slits',
    'bastion-fort-plan',
    'relay-ladder-logic',
    'cone-crack-section',
    'stencil-bridge-letterforms',
  ].map((slug) => [slug, OVERSAMPLE_MUL] as const),
] as const;

describe('Static Patterns 20 III oversample classifications (#4224)', () => {
  it('pins exactly 20 canonical granularity keys and explicit laws', () => {
    expect(EXPECTED).toHaveLength(20);
    expect(new Set(EXPECTED.map(([slug]) => slug)).size).toBe(20);

    for (const [slug, compensation] of EXPECTED) {
      expect(getGranularityParamKey(slug), `${slug} granularity key`).toBe('granularity');
      expect(hasExplicitOversampleCompensation(slug), `${slug} explicit law`).toBe(true);
      expect(getOversampleCompensation(slug), `${slug} oversample law`).toBe(compensation);
    }
  });
});
