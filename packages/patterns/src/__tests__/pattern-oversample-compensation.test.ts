/**
 * Pattern Granularity Refactor (pgen#2093, deep-review Finding 1).
 *
 * The oversample (useTranslate) compensation map is a SEPARATE axis from the
 * zoom→granularity migration fold: it depends on whether a feature's pixel size
 * is canvas-relative, NOT on the migrator's MUL/DIV. These tests pin the
 * empirically-derived classification and guard the "marble trap" cases where the
 * two axes deliberately disagree.
 */
import { describe, it, expect } from 'vitest';
import { getOversampleCompensation, getGranularityParamKey, OVERSAMPLE_MUL, OVERSAMPLE_DIV, OVERSAMPLE_NONE } from '../oversample.js';

describe('getOversampleCompensation', () => {
  it('divisions-class A-types compensate ×scale (mul)', () => {
    for (const p of ['truchet', 'islamic-star', 'kamon-tile', 'tartan', 'voxel-iso-blocks']) {
      expect(getOversampleCompensation(p)).toBe(OVERSAMPLE_MUL);
    }
  });

  it('centered-figure B-geo patterns compensate ÷scale (div)', () => {
    for (const p of [
      'spirograph',
      'harmonograph',
      'maurer-rose',
      'rose-curve',
      'lissajous-weave',
      'clifford-attractor',
      'de-jong-attractor',
      'bouncy-balls',
      'apollonian-gasket',
    ]) {
      expect(getOversampleCompensation(p)).toBe(OVERSAMPLE_DIV);
    }
  });

  it('noise / absolute-pixel patterns need no compensation (none)', () => {
    for (const p of ['marble', 'flow-field', 'domain-warp', 'worley', 'op-art', 'halftone', 'bayer-dither']) {
      expect(getOversampleCompensation(p)).toBe(OVERSAMPLE_NONE);
    }
  });

  it('marble-trap: oversample direction differs from the migration fold', () => {
    // noren/circuit-traces fold DIV for zoom but are canvas/count → oversample mul.
    expect(getOversampleCompensation('noren')).toBe(OVERSAMPLE_MUL);
    expect(getOversampleCompensation('circuit-traces')).toBe(OVERSAMPLE_MUL);
    // marble folds MUL for zoom but is noise → oversample none.
    expect(getOversampleCompensation('marble')).toBe(OVERSAMPLE_NONE);
  });

  it('penrose is mul (radius = max(w,h)/gran), not none', () => {
    expect(getOversampleCompensation('penrose')).toBe(OVERSAMPLE_MUL);
  });

  it('unknown / N/A patterns default to none', () => {
    expect(getOversampleCompensation('solid-color')).toBe(OVERSAMPLE_NONE);
    expect(getOversampleCompensation('gradient')).toBe(OVERSAMPLE_NONE);
    expect(getOversampleCompensation('does-not-exist')).toBe(OVERSAMPLE_NONE);
  });

  it('every compensated pattern has a granularity param key (single source)', () => {
    // kamon-tile is now an A-type with key gridDivisions.
    expect(getGranularityParamKey('kamon-tile')).toBe('gridDivisions');
    expect(getGranularityParamKey('truchet')).toBe('gridDivisions');
    expect(getGranularityParamKey('spirograph')).toBe('granularity');
  });
});
