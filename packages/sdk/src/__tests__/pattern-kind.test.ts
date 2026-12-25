import { describe, expect, it } from 'vitest';
import { getPatternKind, patternMatchesKindScope } from '../pattern-kind.js';

describe('getPatternKind', () => {
  it('classifies a pattern without motion metadata as static', () => {
    expect(getPatternKind({})).toBe('static');
  });

  it('classifies animatable, GPU-only, and combined patterns as animated', () => {
    expect(getPatternKind({ animatable: {} })).toBe('animated');
    expect(getPatternKind({ gpu: {} })).toBe('animated');
    expect(getPatternKind({ animatable: {}, gpu: {} })).toBe('animated');
  });

  it('treats null metadata as absent', () => {
    expect(getPatternKind({ animatable: null, gpu: null })).toBe('static');
  });
});

describe('patternMatchesKindScope', () => {
  const staticPattern = {};
  const gpuOnlyPattern = { gpu: {} };

  it('matches every pattern in all scope', () => {
    expect(patternMatchesKindScope(staticPattern, 'all')).toBe(true);
    expect(patternMatchesKindScope(gpuOnlyPattern, 'all')).toBe(true);
  });

  it('uses the canonical classification for scoped matching', () => {
    expect(patternMatchesKindScope(staticPattern, 'static')).toBe(true);
    expect(patternMatchesKindScope(staticPattern, 'animated')).toBe(false);
    expect(patternMatchesKindScope(gpuOnlyPattern, 'static')).toBe(false);
    expect(patternMatchesKindScope(gpuOnlyPattern, 'animated')).toBe(true);
  });
});
