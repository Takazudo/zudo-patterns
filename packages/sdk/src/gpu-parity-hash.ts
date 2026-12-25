/**
 * Shared CPU mirror of `packages/sdk/src/glsl/lib/hash.glsl`.
 *
 * GLSL Animated Patterns epic pgen#2522; dedup follow-up sub pgen#2588 (from pgen#2562).
 *
 * Every animated GLSL pattern that needs CPU↔GPU parity used to copy-paste its
 * own `iqint1`/`hash21`/`hash22` mirror into its `.ts` file (≈7 patterns). Those
 * copies drifted in spelling (e.g. one wrapped the inner `Math.imul(n,n)` in
 * `>>> 0`, another swapped the XOR operand order, one wrapped `uintToUnitFloat`
 * in `Math.fround` and the rest did not) — exactly the kind of divergence that
 * produced the voronoi-cells `iqint1` bug (a `Math.imul`-vs-`+` typo). This is
 * the single audited source of truth; all CPU mirrors import from here.
 *
 * BIT-EXACTNESS CONTRACT (verified in __tests__/gpu-parity-hash.test.ts):
 * the values produced here are bit-identical to what `hash.glsl` computes for
 * the same inputs, so a CPU `generate()` that uses these helpers byte-matches
 * the GPU `u_modActive == 0.0` static branch.
 *
 * GLSL → JS faithfulness notes (do not "simplify" these away):
 *   - `iqint1` is pure uint32 modular arithmetic. `Math.imul` performs a 32-bit
 *     wrapping multiply and only reads the low 32 bits of each operand, so the
 *     intermediate `Math.imul(n, n)` does NOT need an extra `>>> 0` — `Math.imul`
 *     already truncates. The `>>> 0` after each `+`/`^`/`<<` keeps the value an
 *     unsigned 32-bit int. There is exactly ONE `+ 1376312589`, on the OUTER
 *     product (not inside `inner`).
 *   - `floatBitsToUint` reinterprets a float32 bit pattern (GLSL `floatBitsToUint`).
 *     The host value is first narrowed to float32 by the Float32Array store, which
 *     mirrors the GPU `highp float` storage. Works for negative inputs too.
 *   - `uintToUnitFloat` is `float(n) / 2^32` evaluated in float32, like the GPU.
 *     `Math.fround` makes the float32 narrowing explicit. Because the divisor
 *     2^32 is a power of two, the division is exact (an exponent shift, no
 *     mantissa rounding), so `Math.fround((n>>>0)/2^32)` equals the GPU's
 *     `float(n) / 4294967296.0`. NOTE: at n = 0xffffffff this returns exactly
 *     1.0 — the documented "returns 1.0" float32 edge case; it matches the GPU,
 *     so it is intentional, not a bug.
 */

// Scratch views for floatBitsToUint — reused to avoid per-call allocation.
const _fbuBuf = new ArrayBuffer(4);
const _fbuF32 = new Float32Array(_fbuBuf);
const _fbuU32 = new Uint32Array(_fbuBuf);

const GOLDEN = 0x9e3779b9; // golden-ratio uint32 offset, decorrelates hash channels

/**
 * Inigo Quilez `iqint1` — 32-bit integer avalanche hash. Mirrors
 * `lib/hash.glsl` exactly: `n = n*(n*n*15731 + 789221) + 1376312589`, all mod
 * 2^32, after the `n = (n << 13) ^ n` mix.
 */
export function iqint1(n: number): number {
  n = n >>> 0;
  n = ((n << 13) ^ n) >>> 0;
  const inner = (Math.imul(Math.imul(n, n), 15731) + 789221) >>> 0;
  n = (Math.imul(n, inner) + 1376312589) >>> 0;
  return n >>> 0;
}

/** Reinterpret a float's bit pattern as a uint32 (GLSL `floatBitsToUint`). */
export function floatBitsToUint(f: number): number {
  _fbuF32[0] = f;
  return _fbuU32[0] >>> 0;
}

/** Convert a uint32 hash result to a float in [0, 1) (GLSL `uintToUnitFloat`). */
export function uintToUnitFloat(n: number): number {
  return Math.fround((n >>> 0) / 4294967296.0);
}

/** GLSL `hash11`: float -> [0, 1). */
export function hash11(p: number): number {
  return uintToUnitFloat(iqint1(floatBitsToUint(p)));
}

/** GLSL `hash21`: vec2 -> [0, 1). */
export function hash21(x: number, y: number): number {
  const a = iqint1(floatBitsToUint(x));
  const b = iqint1((floatBitsToUint(y) + a) >>> 0);
  return uintToUnitFloat(b);
}

/** GLSL `hash22`: vec2 -> vec2 in [0, 1)^2. */
export function hash22(x: number, y: number): [number, number] {
  const a = iqint1(floatBitsToUint(x));
  const b = iqint1((floatBitsToUint(y) + a) >>> 0);
  const c = iqint1((b + GOLDEN) >>> 0);
  const d = iqint1((c + GOLDEN) >>> 0);
  return [uintToUnitFloat(c), uintToUnitFloat(d)];
}

/** GLSL `hash33`: vec3 -> vec3 in [0, 1)^3. */
export function hash33(x: number, y: number, z: number): [number, number, number] {
  const a = iqint1(floatBitsToUint(x));
  const b = iqint1((floatBitsToUint(y) + a) >>> 0);
  const c = iqint1((floatBitsToUint(z) + b) >>> 0);
  const d = iqint1((c + GOLDEN) >>> 0);
  const e = iqint1((d + GOLDEN) >>> 0);
  const f = iqint1((e + GOLDEN) >>> 0);
  return [uintToUnitFloat(d), uintToUnitFloat(e), uintToUnitFloat(f)];
}
