import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { patternRegistry } from '../index.js';
import { SMOKE_CHUNKS } from './smoke-chunk-manifest.js';

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const chunkFilePattern = /^pattern-smoke-\d+\.test\.ts$/;

function diskChunkFiles(): string[] {
  return fs.readdirSync(testDirectory).filter((name) => chunkFilePattern.test(name)).sort();
}

describe('smoke chunk manifest', () => {
  it('lists exactly the chunk files present on disk', () => {
    const manifestFiles = SMOKE_CHUNKS.map((chunk) => chunk.fileName).sort();
    expect(manifestFiles).toEqual(diskChunkFiles());
    for (const fileName of manifestFiles) {
      expect(fs.existsSync(path.join(testDirectory, fileName))).toBe(true);
    }
  });

  it('covers every registered pattern exactly once', () => {
    const names = SMOKE_CHUNKS.flatMap((chunk) => chunk.patterns.map((pattern) => pattern.name));
    expect(names.sort()).toEqual(patternRegistry.map((pattern) => pattern.name).sort());
  });

  it('keeps manifest assignments non-empty and chunk names unique', () => {
    expect(SMOKE_CHUNKS.length).toBeGreaterThanOrEqual(6);
    expect(SMOKE_CHUNKS.length).toBeLessThanOrEqual(10);
    expect(new Set(SMOKE_CHUNKS.map((chunk) => chunk.fileName)).size).toBe(SMOKE_CHUNKS.length);
    for (const chunk of SMOKE_CHUNKS) expect(chunk.patterns.length).toBeGreaterThan(0);
  });
});
