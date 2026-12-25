import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { patternsByName } from '../index.js';
import {
  ANIMATED_CONTRACT_CHUNKS,
  ANIMATED_CONTRACT_PATTERN_NAMES,
  LEGACY_GPU_PATTERN_NAMES,
} from './animated-contract-manifest.js';

const TEST_DIR = path.dirname(new URL(import.meta.url).pathname);
const CHUNK_FILE_RE = /^animated-contract-chunk-\d{2}\.test\.ts$/;

describe('animated contract chunk manifest guard', () => {
  it('lists exactly the chunk files present on disk', () => {
    const expected = ANIMATED_CONTRACT_CHUNKS.map((chunk) => chunk.file).sort();
    const actual = fs.readdirSync(TEST_DIR).filter((file) => CHUNK_FILE_RE.test(file)).sort();
    expect(actual).toEqual(expected);
    for (const file of expected) expect(fs.existsSync(path.join(TEST_DIR, file)), file).toBe(true);
  });

  it('has no duplicate pattern assignments', () => {
    expect(new Set(ANIMATED_CONTRACT_PATTERN_NAMES).size).toBe(ANIMATED_CONTRACT_PATTERN_NAMES.length);
  });

  it('equals the registry GPU sweep boundary with no omissions', () => {
    const excluded = new Set<string>(LEGACY_GPU_PATTERN_NAMES);
    const registryNames = [...patternsByName.values()]
      .filter((pattern) => pattern.gpu && !excluded.has(pattern.name))
      .map((pattern) => pattern.name)
      .sort();
    expect([...ANIMATED_CONTRACT_PATTERN_NAMES].sort()).toEqual(registryNames);
  });

  it('keeps every explicit legacy exclusion live and GPU-backed', () => {
    for (const name of LEGACY_GPU_PATTERN_NAMES) {
      expect(patternsByName.get(name)?.gpu, name).toBeDefined();
    }
  });
});
