import { describe, expect, it } from 'vitest';
import {
  classifyParam,
  getModulationProfile,
  STRUCTURAL_KEY_SUBSTRINGS,
  type ModulationProfile,
} from '../modulation-profile.js';
import type { SliderParamDef } from '../types.js';

/**
 * Build a SliderParamDef with sensible defaults; override only what a case
 * cares about. The classifier reads `key`, `step`, `granularity`, and
 * `modulationProfile` — nothing else — so the other fields are filler.
 */
function slider(overrides: Partial<SliderParamDef> & Pick<SliderParamDef, 'key' | 'step'>): SliderParamDef {
  return {
    type: 'slider',
    label: overrides.label ?? overrides.key,
    min: 0,
    max: 100,
    defaultValue: 0,
    ...overrides,
  };
}

describe('STRUCTURAL_KEY_SUBSTRINGS contract', () => {
  it('is the exact agreed list (the audit + UI subs read this verbatim)', () => {
    expect([...STRUCTURAL_KEY_SUBSTRINGS]).toEqual([
      'count',
      'divisions',
      'density',
      'rows',
      'columns',
      'segments',
    ]);
  });

  it('every needle is already lowercase (matching is case-insensitive on the key)', () => {
    for (const needle of STRUCTURAL_KEY_SUBSTRINGS) {
      expect(needle).toBe(needle.toLowerCase());
    }
  });

  it('does NOT include "cells" (would mis-tag the integer-step cellSize dimension)', () => {
    expect(STRUCTURAL_KEY_SUBSTRINGS as readonly string[]).not.toContain('cells');
  });
});

describe('getModulationProfile — structural (integer step + count/density key)', () => {
  it('gridDivisions, step 1 -> structural', () => {
    expect(getModulationProfile(slider({ key: 'gridDivisions', step: 1 }))).toBe('structural');
  });

  it('divisions, step 1 -> structural', () => {
    expect(getModulationProfile(slider({ key: 'divisions', step: 1 }))).toBe('structural');
  });

  it('count, step 1 -> structural', () => {
    expect(getModulationProfile(slider({ key: 'count', step: 1 }))).toBe('structural');
  });

  it('parentCount, step 1 -> structural', () => {
    expect(getModulationProfile(slider({ key: 'parentCount', step: 1 }))).toBe('structural');
  });

  it('overlapCount, step 1 -> structural', () => {
    expect(getModulationProfile(slider({ key: 'overlapCount', step: 1 }))).toBe('structural');
  });

  it('density (rain-lines), step 10 -> structural (integer step > 1 still counts)', () => {
    expect(getModulationProfile(slider({ key: 'density', step: 10 }))).toBe('structural');
  });

  it('stripDensity, step 1 -> structural', () => {
    expect(getModulationProfile(slider({ key: 'stripDensity', step: 1 }))).toBe('structural');
  });

  it('CASE-INSENSITIVITY: depthRows (capital R), step 1 -> structural', () => {
    // The semantic fragment is capitalized in the real camelCase key. A
    // case-SENSITIVE check for "rows" would miss this and silently downgrade
    // the entire structural class to 'stepped'. This is the canary test.
    expect(getModulationProfile(slider({ key: 'depthRows', step: 1 }))).toBe('structural');
  });

  it('CASE-INSENSITIVITY: gridDivisions matches the lowercased "divisions"', () => {
    expect(getModulationProfile(slider({ key: 'gridDivisions', step: 1 }))).toBe('structural');
  });
});

describe('getModulationProfile — integer gate ordering (structural is AND integer)', () => {
  it('overlayDensity, step 0.05 -> smooth (key matches "density" but step is float)', () => {
    // Proves the integer gate is INSIDE the structural condition: a continuous
    // param whose key contains a structural needle must NOT become structural.
    expect(getModulationProfile(slider({ key: 'overlayDensity', step: 0.05 }))).toBe('smooth');
  });

  it('overlayDensity with an explicit integer step -> structural (sanity: only the float gates it out)', () => {
    expect(getModulationProfile(slider({ key: 'overlayDensity', step: 1 }))).toBe('structural');
  });
});

describe('getModulationProfile — stepped (integer step, NON-structural key)', () => {
  it('sides (Polygon Sides), step 1 -> stepped', () => {
    expect(getModulationProfile(slider({ key: 'sides', step: 1 }))).toBe('stepped');
  });

  it('numerator, step 1 -> stepped (count/density needle absent)', () => {
    expect(getModulationProfile(slider({ key: 'numerator', step: 1 }))).toBe('stepped');
  });

  it('denominator, step 1 -> stepped', () => {
    expect(getModulationProfile(slider({ key: 'denominator', step: 1 }))).toBe('stepped');
  });

  it('octaves, step 1 -> stepped', () => {
    expect(getModulationProfile(slider({ key: 'octaves', step: 1 }))).toBe('stepped');
  });

  it('maxDepth, step 1 -> stepped', () => {
    expect(getModulationProfile(slider({ key: 'maxDepth', step: 1 }))).toBe('stepped');
  });

  it('cellSize (integer-step DIMENSION) -> stepped, NOT structural', () => {
    // The reason 'cells' is excluded from the needle list: cellSize is a tile
    // dimension, not a count, and must not be treated as a layout re-seed.
    expect(getModulationProfile(slider({ key: 'cellSize', step: 1 }))).toBe('stepped');
  });

  it('rowHeight (integer step) -> stepped, NOT structural ("rows" plural avoids matching "rowheight")', () => {
    expect(getModulationProfile(slider({ key: 'rowHeight', step: 1 }))).toBe('stepped');
  });

  it('gridSize (integer step) -> stepped, NOT structural (no "divisions"/"density" needle)', () => {
    expect(getModulationProfile(slider({ key: 'gridSize', step: 1 }))).toBe('stepped');
  });
});

describe('getModulationProfile — smooth (continuous float step)', () => {
  it('strokeWidth, step 0.1 -> smooth', () => {
    expect(getModulationProfile(slider({ key: 'strokeWidth', step: 0.1 }))).toBe('smooth');
  });

  it('lineWidth, step 0.01 -> smooth', () => {
    expect(getModulationProfile(slider({ key: 'lineWidth', step: 0.01 }))).toBe('smooth');
  });

  it('shrink, step 0.01 -> smooth', () => {
    expect(getModulationProfile(slider({ key: 'shrink', step: 0.01 }))).toBe('smooth');
  });

  it('scrollY, step 0.001 -> smooth', () => {
    expect(getModulationProfile(slider({ key: 'scrollY', step: 0.001 }))).toBe('smooth');
  });

  it('thickness, step 0.5 -> smooth (non-integer float)', () => {
    expect(getModulationProfile(slider({ key: 'thickness', step: 0.5 }))).toBe('smooth');
  });
});

describe('getModulationProfile — granularity', () => {
  it('granularity:true -> granularity (float step 0.05)', () => {
    expect(
      getModulationProfile(slider({ key: 'granularity', step: 0.05, granularity: true })),
    ).toBe('granularity');
  });

  it('granularity:true on a key that ALSO matches a structural needle -> still granularity', () => {
    // granularity precedence sits above the structural heuristic.
    expect(
      getModulationProfile(slider({ key: 'cellSize', step: 1, granularity: true })),
    ).toBe('granularity');
  });

  it('granularity:false is treated as absent (falls through to heuristic)', () => {
    expect(getModulationProfile(slider({ key: 'gridDivisions', step: 1, granularity: false }))).toBe(
      'structural',
    );
  });
});

describe('getModulationProfile — explicit modulationProfile override wins for every category', () => {
  const categories: ModulationProfile[] = ['smooth', 'stepped', 'structural', 'granularity'];

  for (const profile of categories) {
    it(`override "${profile}" beats the heuristic on an otherwise-smooth float slider`, () => {
      expect(
        getModulationProfile(slider({ key: 'strokeWidth', step: 0.1, modulationProfile: profile })),
      ).toBe(profile);
    });

    it(`override "${profile}" beats the structural heuristic (gridDivisions step 1)`, () => {
      expect(
        getModulationProfile(slider({ key: 'gridDivisions', step: 1, modulationProfile: profile })),
      ).toBe(profile);
    });

    it(`override "${profile}" beats the granularity flag`, () => {
      // Explicit override is rule #1, above the granularity:true short-circuit.
      expect(
        getModulationProfile(
          slider({ key: 'granularity', step: 0.05, granularity: true, modulationProfile: profile }),
        ),
      ).toBe(profile);
    });
  }
});

describe('classifyParam alias', () => {
  it('is the same function as getModulationProfile', () => {
    expect(classifyParam).toBe(getModulationProfile);
  });

  it('classifies a structural param identically', () => {
    expect(classifyParam(slider({ key: 'gridDivisions', step: 1 }))).toBe('structural');
  });
});
