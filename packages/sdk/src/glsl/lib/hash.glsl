// =============================================================================
//   GPU hash functions — deterministic, banding-free
// =============================================================================
//
//   GPU twin of packages/core/src/{hash.ts, seeded-random.ts}. Same property:
//   given the same seed and the same coordinate, you get the same value
//   every time on every GPU (modulo highp float ULP rounding).
//
//   Algorithm: Inigo Quilez `iqint1` integer hash — 32-bit avalanche-style
//   PCG variant, well-known reference, no obvious banding.
//   Source: https://www.shadertoy.com/view/llGSzw
//
//   API:
//     uint  iqint1(uint n)              -- 32-bit -> 32-bit hash
//     float hash11(float p)             -- float -> [0, 1)
//     float hash21(vec2 p)              -- vec2  -> [0, 1)
//     vec2  hash22(vec2 p)              -- vec2  -> vec2 in [0, 1)^2
//     vec3  hash33(vec3 p)              -- vec3  -> vec3 in [0, 1)^3
//
//   Deterministic-seed pattern (CPU parity):
//     float v = hash21(p + u_seed * 1234.5); // mix u_seed into spatial hash
//
// =============================================================================

// Inigo Quilez's `iqint1` — high-quality 32-bit integer hash.
// (https://www.shadertoy.com/view/llGSzw)
uint iqint1(uint n) {
  n = (n << 13u) ^ n;
  n = n * (n * n * 15731u + 789221u) + 1376312589u;
  return n;
}

// Convert a uint hash result to a float in [0, 1).
// 1.0 / 2^32. Using division (not multiplication by float-rounded constant)
// because the literal divisor is exact at compile time and avoids the
// "ULP-rounded constant returns 1.0" surprise.
float uintToUnitFloat(uint n) {
  return float(n) / 4294967296.0;
}

float hash11(float p) {
  // floatBitsToUint reuses the bit pattern; works for negative inputs too.
  return uintToUnitFloat(iqint1(floatBitsToUint(p)));
}

float hash21(vec2 p) {
  // 2D -> 1D: hash each component then combine via XOR-folded second hash.
  uint a = iqint1(floatBitsToUint(p.x));
  uint b = iqint1(floatBitsToUint(p.y) + a);
  return uintToUnitFloat(b);
}

vec2 hash22(vec2 p) {
  // Each output channel is the result of an iqint1 round seeded with a
  // distinct golden-ratio offset of the previous round, so the two
  // channels are decorrelated even when the input p is on an axis-aligned
  // line (where naive `iqint1(x), iqint1(y)` would show streaking).
  uint a = iqint1(floatBitsToUint(p.x));
  uint b = iqint1(floatBitsToUint(p.y) + a);
  uint c = iqint1(b + 0x9E3779B9u);
  uint d = iqint1(c + 0x9E3779B9u);
  return vec2(uintToUnitFloat(c), uintToUnitFloat(d));
}

vec3 hash33(vec3 p) {
  // Same decorrelation strategy as hash22: every output channel comes from
  // its own iqint1 round, separated from the next by a golden-ratio offset.
  // Without this, hash33((x, 0, 0)) channels are visibly correlated and
  // anyone using hash33 for scattered points gets banded sampling.
  uint a = iqint1(floatBitsToUint(p.x));
  uint b = iqint1(floatBitsToUint(p.y) + a);
  uint c = iqint1(floatBitsToUint(p.z) + b);
  uint d = iqint1(c + 0x9E3779B9u);
  uint e = iqint1(d + 0x9E3779B9u);
  uint f = iqint1(e + 0x9E3779B9u);
  return vec3(uintToUnitFloat(d), uintToUnitFloat(e), uintToUnitFloat(f));
}
