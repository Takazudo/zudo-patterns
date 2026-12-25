/** Deals every registered pattern out over the smoke test files. A new pattern needs no entry. */
import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { patternRegistry } from '../index.js';

export type SmokeChunk = {
  readonly fileName: string;
  readonly patterns: readonly PatternGenerator[];
};

const CHUNK_COUNT = 8;

export const SMOKE_CHUNKS: readonly SmokeChunk[] = Array.from({ length: CHUNK_COUNT }, (_, chunk) => ({
  fileName: `pattern-smoke-${String(chunk + 1).padStart(2, '0')}.test.ts`,
  patterns: patternRegistry.filter((_pattern, index) => index % CHUNK_COUNT === chunk),
}));

export function getSmokeChunk(fileName: string): SmokeChunk {
  const chunk = SMOKE_CHUNKS.find((candidate) => candidate.fileName === fileName);
  if (!chunk) throw new Error(`Unknown smoke chunk: ${fileName}`);
  return chunk;
}
