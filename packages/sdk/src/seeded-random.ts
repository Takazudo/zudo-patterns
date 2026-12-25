import { hashString } from './hash.js';

/**
 * Mulberry32 PRNG: seed -> () => number (0-1 range)
 */
export function createRandom(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Frame-aware PRNG factory: mixes a string seed and a frame index into a
 * deterministic numeric seed, then returns a Mulberry32 PRNG.
 *
 * The null-byte separator ensures that (seed="abc1", frame=23) and
 * (seed="abc12", frame=3) produce distinct sequences.
 *
 * The same (seed, frameIndex) pair always produces the same sequence
 * regardless of call order or intermediate operations.
 */
export function createFrameRandom(seed: string, frameIndex: number): () => number {
  return createRandom(hashString(`${seed}\0${frameIndex}`));
}
