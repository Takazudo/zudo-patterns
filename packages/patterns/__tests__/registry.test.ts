import { describe, expect, it } from 'vitest';
import { PATTERN_FAMILIES, PATTERN_FAMILY_BY_NAME } from '../src/families.js';
import { patternRegistry } from '../src/patterns/index.js';

const names = patternRegistry.map((pattern) => pattern.name);

describe('pattern registry', () => {
  it('has every slug once', () => {
    expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
  });

  it('has a family for every pattern', () => {
    const missing = names.filter((name) => !Object.hasOwn(PATTERN_FAMILY_BY_NAME, name));
    expect(missing, 'add these to PATTERN_FAMILY_BY_NAME in src/families.ts').toEqual([]);
  });

  it('has a pattern for every family entry', () => {
    const registered = new Set(names);
    const left = Object.keys(PATTERN_FAMILY_BY_NAME).filter((name) => !registered.has(name));
    expect(left, 'src/families.ts names patterns that are not registered').toEqual([]);
  });

  it('uses only families that exist', () => {
    const families = new Set(PATTERN_FAMILIES.map((family) => family.id));
    expect(Object.entries(PATTERN_FAMILY_BY_NAME).filter(([, family]) => !families.has(family))).toEqual([]);
  });
});
