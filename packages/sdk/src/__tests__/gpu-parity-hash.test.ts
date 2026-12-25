/**
 * gpu-parity-hash.test.ts — bit-exact CPU↔GPU agreement for the shared
 * `_gpu-parity-hash.ts` mirror of `packages/sdk/src/glsl/lib/hash.glsl`.
 *
 * Sub pgen#2588 (dedup follow-up from pgen#2562). The CPU mirror used by every animated
 * GLSL pattern's `generate()` MUST be bit-identical to the GPU shader so the CPU
 * static frame byte-matches the GPU `u_modActive == 0.0` branch. A `Math.imul`
 * -vs-`+` typo in this exact code already caused the voronoi-cells bug, so the
 * assertion here is genuine equality, not approximate.
 *
 * STRATEGY: the helper computes the hash with `Math.imul` / `Math.fround`. This
 * test re-derives the GLSL reference INDEPENDENTLY with BigInt uint32 modular
 * arithmetic and a manual IEEE-754 float32 model (DataView, no `Math.imul`, no
 * `Math.fround`) — an independent oracle, so passing proves the helper matches
 * the GLSL algorithm rather than merely matching itself. A handful of frozen
 * literal anchors guard against the oracle and helper drifting together.
 */
import { describe, it, expect } from 'vitest';
import {
  iqint1,
  floatBitsToUint,
  uintToUnitFloat,
  hash11,
  hash21,
  hash22,
  hash33,
} from '../gpu-parity-hash.js';

// ── Independent GLSL oracle (BigInt uint32 + manual float32) ──────────────────

const M = 1n << 32n;
const u32 = (x: bigint): bigint => ((x % M) + M) % M;
const add32 = (a: number, b: number): number =>
  Number(u32(BigInt(a >>> 0) + BigInt(b >>> 0)));

/** GLSL iqint1 in pure BigInt modular arithmetic — no Math.imul. */
function oracleIqint1(nNum: number): number {
  let n = BigInt(nNum >>> 0);
  n = u32(u32(n << 13n) ^ n);
  const inner = u32(u32(u32(n * n) * 15731n) + 789221n);
  n = u32(u32(n * inner) + 1376312589n);
  return Number(n & (M - 1n));
}

const _dv = new DataView(new ArrayBuffer(4));
/** GLSL floatBitsToUint — independent of the helper's scratch arrays. */
function oracleFloatBitsToUint(f: number): number {
  _dv.setFloat32(0, f, true);
  return _dv.getUint32(0, true) >>> 0;
}
/** Narrow a JS number to float32 via a DataView round-trip (no Math.fround). */
function toF32(x: number): number {
  _dv.setFloat32(0, x, true);
  return _dv.getFloat32(0, true);
}
/** GLSL uintToUnitFloat = float(n) / 2^32 in float32. */
function oracleUintToUnitFloat(n: number): number {
  return toF32(toF32(n >>> 0) / 4294967296.0);
}

const GOLDEN = 0x9e3779b9;
function oracleHash11(p: number): number {
  return oracleUintToUnitFloat(oracleIqint1(oracleFloatBitsToUint(p)));
}
function oracleHash21(x: number, y: number): number {
  const a = oracleIqint1(oracleFloatBitsToUint(x));
  const b = oracleIqint1(add32(oracleFloatBitsToUint(y), a));
  return oracleUintToUnitFloat(b);
}
function oracleHash22(x: number, y: number): [number, number] {
  const a = oracleIqint1(oracleFloatBitsToUint(x));
  const b = oracleIqint1(add32(oracleFloatBitsToUint(y), a));
  const c = oracleIqint1(add32(b, GOLDEN));
  const d = oracleIqint1(add32(c, GOLDEN));
  return [oracleUintToUnitFloat(c), oracleUintToUnitFloat(d)];
}
function oracleHash33(x: number, y: number, z: number): [number, number, number] {
  const a = oracleIqint1(oracleFloatBitsToUint(x));
  const b = oracleIqint1(add32(oracleFloatBitsToUint(y), a));
  const c = oracleIqint1(add32(oracleFloatBitsToUint(z), b));
  const d = oracleIqint1(add32(c, GOLDEN));
  const e = oracleIqint1(add32(d, GOLDEN));
  const f = oracleIqint1(add32(e, GOLDEN));
  return [oracleUintToUnitFloat(d), oracleUintToUnitFloat(e), oracleUintToUnitFloat(f)];
}

// ── Inputs ────────────────────────────────────────────────────────────────────

const UINT_INPUTS = [0, 1, 2, 42, 255, 256, 0x9e3779b9 >>> 0, 0xffffffff, 123456789];
const FLOAT_INPUTS = [0, 0.5, 1, -1, 3.14159, 42, 100.25, -7.5, 1234.5];
const VEC2_INPUTS: [number, number][] = [
  [0, 0],
  [1, 2],
  [3.5, 7.25],
  [42, 42],
  [-1, -1],
  [100.5, 200.25],
  [1234.5, 5678.25],
];
const VEC3_INPUTS: [number, number, number][] = [
  [0, 0, 0],
  [1, 2, 3],
  [3.5, 7.25, -1.5],
  [42, 42, 42],
  [100.5, 200.25, 300.75],
];

describe('gpuParityHash — bit-exact vs lib/hash.glsl (independent oracle)', () => {
  it('iqint1 matches the GLSL BigInt oracle for known uints', () => {
    for (const n of UINT_INPUTS) {
      expect(iqint1(n)).toBe(oracleIqint1(n));
    }
  });

  it('floatBitsToUint matches the GLSL DataView oracle', () => {
    for (const f of FLOAT_INPUTS) {
      expect(floatBitsToUint(f)).toBe(oracleFloatBitsToUint(f));
    }
  });

  it('uintToUnitFloat matches the GLSL float32 oracle (Object.is — exact bits)', () => {
    for (const n of UINT_INPUTS) {
      expect(Object.is(uintToUnitFloat(n), oracleUintToUnitFloat(n))).toBe(true);
    }
  });

  it('hash11 matches the oracle exactly', () => {
    for (const p of FLOAT_INPUTS) {
      expect(Object.is(hash11(p), oracleHash11(p))).toBe(true);
    }
  });

  it('hash21 matches the oracle exactly', () => {
    for (const [x, y] of VEC2_INPUTS) {
      expect(Object.is(hash21(x, y), oracleHash21(x, y))).toBe(true);
    }
  });

  it('hash22 matches the oracle exactly (both channels)', () => {
    for (const [x, y] of VEC2_INPUTS) {
      const got = hash22(x, y);
      const exp = oracleHash22(x, y);
      expect(Object.is(got[0], exp[0])).toBe(true);
      expect(Object.is(got[1], exp[1])).toBe(true);
    }
  });

  it('hash33 matches the oracle exactly (all three channels)', () => {
    for (const [x, y, z] of VEC3_INPUTS) {
      const got = hash33(x, y, z);
      const exp = oracleHash33(x, y, z);
      expect(Object.is(got[0], exp[0])).toBe(true);
      expect(Object.is(got[1], exp[1])).toBe(true);
      expect(Object.is(got[2], exp[2])).toBe(true);
    }
  });

  // Frozen anchors — guard against the oracle and helper silently drifting
  // together. These are the GLSL reference values for representative inputs.
  it('matches frozen GLSL reference anchors', () => {
    expect(iqint1(0)).toBe(1376312589);
    expect(iqint1(0xffffffff)).toBe(2254722229);
    expect(iqint1(0x9e3779b9 >>> 0)).toBe(1369635893);

    expect(hash11(0)).toBe(0.32044774293899536);
    expect(hash21(0, 0)).toBe(0.6780064702033997);
    expect(hash21(1234.5, 5678.25)).toBe(0.8422108292579651);
    expect(hash22(3.5, 7.25)).toEqual([0.038186803460121155, 0.3362256586551666]);
    expect(hash33(1, 2, 3)).toEqual([
      0.46637341380119324, 0.969802737236023, 0.8788141012191772,
    ]);
  });

  // The documented float32 edge case: n = 0xffffffff yields exactly 1.0.
  // This matches the GPU and is intentional (see hash.glsl comment).
  it('uintToUnitFloat(0xffffffff) returns exactly 1.0 (GPU edge case)', () => {
    expect(uintToUnitFloat(0xffffffff)).toBe(1.0);
  });
});
