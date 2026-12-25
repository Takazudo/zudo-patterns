import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runChecks } from '../checks.ts';
import { loadPatternFile } from '../load-pattern.ts';
import { nameProblem, patternSource } from '../scaffold.ts';

describe('a new pattern', () => {
  it('passes every check before anyone edits it', async () => {
    // Inside this package, so that the file finds the SDK.
    const folder = await mkdtemp(path.join(fileURLToPath(new URL('.', import.meta.url)), 'tmp-scaffold-'));
    try {
      const file = path.join(folder, 'tile-9-lines.ts');
      await writeFile(file, patternSource('tile-9-lines'));
      const loaded = await loadPatternFile(file, 'tile-9-lines');
      expect(loaded.pattern.displayName).toBe('Tile 9 Lines');
      const notPassed = runChecks(loaded, { mono: true, wide: true, fuzz: true }).filter(({ status }) => status !== 'pass');
      // Granularity changes the number of cells, so it changes the number of draws too.
      expect(notPassed.map(({ id, status }) => ({ id, status }))).toEqual([{ id: 'random-draws', status: 'warn' }]);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it.each(['Upper', 'two--hyphens', '9-first', '../up', 'a'.repeat(41)])('cannot be called %s', (name) => {
    expect(nameProblem(name)).not.toBeNull();
  });
});
