import { describe, expect, it } from 'vitest';
import { PATTERN_NAMES } from '../names.js';
import { PATTERN_LOADERS } from '../loaders.js';
import { patternRegistry, patternsByName } from '../patterns/index.js';

// pgen#6617: the lazy browser entry's id → import() map must cover exactly the
// live registry, and each loader must hand back the registered definition.
describe('PATTERN_LOADERS', () => {
  it('has one loader per registered pattern', () => {
    expect(Object.keys(PATTERN_LOADERS).sort()).toEqual(patternRegistry.map((pattern) => pattern.name).sort());
  });

  it('covers every catalog id', () => {
    const missing = PATTERN_NAMES.filter((id) => !Object.hasOwn(PATTERN_LOADERS, id));
    expect(missing).toEqual([]);
  });

  it('resolves every loader to the registered definition', async () => {
    const mismatched: string[] = [];
    for (const [id, load] of Object.entries(PATTERN_LOADERS)) {
      if ((await load()) !== patternsByName.get(id)) mismatched.push(id);
    }
    expect(mismatched).toEqual([]);
  });
});
