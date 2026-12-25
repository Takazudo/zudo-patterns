// =============================================================================
//   helpers2 — extended GLSL helper toolbox for the animated-pattern wave
// =============================================================================
//
//   A grab-bag of reusable helpers the 30 new GLSL animated patterns lean on.
//   Kept in one chunk so a single `'helpers2'` include unlocks all of them.
//
//   DEPENDENCY ORDER — include AFTER hash.glsl, noise2d.glsl, and fbm.glsl:
//     - voronoiF1F2 / valueNoise / curlNoise reuse hash22 / hash21 from
//       hash.glsl rather than redefining their own hashes (no name collisions).
//     - This chunk intentionally does NOT redefine hash11/hash21/hash22/hash33,
//       simplexNoise2D, or fbm — it builds on top of them.
//
//   API:
//     mat2  rot2(float a)               -- 2x2 rotation matrix for angle `a` (rad)
//     vec3  voronoiF1F2(vec2 p)         -- Worley noise: (F1, F2, cellHash)
//                                          .x = nearest feature distance (F1)
//                                          .y = 2nd-nearest distance     (F2)
//                                          .z = hash of the F1 cell      [0,1)
//     vec2  curlNoise(vec2 p)           -- divergence-free 2D curl of a value-noise
//                                          potential field (for flow/advection)
//     vec3  hsv2rgb(vec3 c)             -- HSV (h,s,v in [0,1]) -> RGB [0,1]
//     vec3  rgb2hsv(vec3 c)             -- RGB [0,1] -> HSV (h,s,v in [0,1])
//     vec2  toPolar(vec2 p)            -- cartesian -> (radius, angle) angle in (-PI,PI]
//     vec2  fromPolar(vec2 rt)          -- (radius, angle) -> cartesian
//     float valueNoise(vec2 p)          -- bilinear value noise, output [0,1]
//     float smin(float a, float b, float k) -- polynomial smooth-min (k = blend width)
//
// =============================================================================

const float HELPERS2_PI = 3.14159265358979323846;

// 2x2 rotation matrix (column-major mat2(c,-s,s,c)). `m * v` rotates v CLOCKWISE
// by `a` radians in math/y-up coords: e.g. a=π/2 maps (1,0) -> (0,-1).
mat2 rot2(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat2(c, -s, s, c);
}

// -----------------------------------------------------------------------------
//   Worley / Voronoi F1-F2 noise
// -----------------------------------------------------------------------------
//   Standard 3x3 neighbourhood scan. Each cell scatters one feature point via
//   hash22 (reused from hash.glsl) so the result is deterministic and matches
//   the project's banding-free hash. Returns the nearest (F1) and second-
//   nearest (F2) Euclidean distances plus a [0,1) hash of the F1 cell so
//   callers can tint cells independently.
vec3 voronoiF1F2(vec2 p) {
  vec2 baseCell = floor(p);
  vec2 f = fract(p);

  float f1 = 8.0;       // nearest distance so far (large sentinel)
  float f2 = 8.0;       // second-nearest distance so far
  vec2 f1Cell = baseCell;

  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 cell = baseCell + vec2(float(i), float(j));
      // Feature point position within the neighbour cell, in [0,1)^2.
      vec2 feature = vec2(float(i), float(j)) + hash22(cell);
      vec2 diff = feature - f;
      float d = length(diff);
      if (d < f1) {
        f2 = f1;
        f1 = d;
        f1Cell = cell;
      } else if (d < f2) {
        f2 = d;
      }
    }
  }

  return vec3(f1, f2, hash21(f1Cell));
}

// -----------------------------------------------------------------------------
//   Value noise (bilinear) — independent of the simplex noise in noise2d.glsl
// -----------------------------------------------------------------------------
//   Lattice value noise: hash the four integer corners, smoothstep-interpolate.
//   Output remapped to [0,1]. Cheaper and smoother-looking than simplex for
//   potential fields (used by curlNoise below). Reuses hash21 from hash.glsl.
float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  // Quintic smoothstep (Perlin's fade) for C2 continuity.
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);

  float a = hash21(i + vec2(0.0, 0.0));
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));

  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// -----------------------------------------------------------------------------
//   Curl noise (2D)
// -----------------------------------------------------------------------------
//   Divergence-free vector field: curl of a scalar potential `valueNoise`.
//   In 2D the curl of a scalar potential phi is (dphi/dy, -dphi/dx). Gradients
//   are taken by finite differences. The result is ideal for advecting
//   particles / warping coords with swirling, mass-preserving flow.
vec2 curlNoise(vec2 p) {
  const float eps = 0.001;
  float n1 = valueNoise(p + vec2(0.0, eps));
  float n2 = valueNoise(p - vec2(0.0, eps));
  float n3 = valueNoise(p + vec2(eps, 0.0));
  float n4 = valueNoise(p - vec2(eps, 0.0));

  float dphi_dy = (n1 - n2) / (2.0 * eps);
  float dphi_dx = (n3 - n4) / (2.0 * eps);

  return vec2(dphi_dy, -dphi_dx);
}

// -----------------------------------------------------------------------------
//   HSV <-> RGB (the classic IQ branchless form)
// -----------------------------------------------------------------------------
//   All channels in [0,1]. hsv2rgb(rgb2hsv(c)) round-trips within float ULP.
vec3 hsv2rgb(vec3 c) {
  vec3 rgb = clamp(
    abs(mod(c.x * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0,
    0.0,
    1.0
  );
  return c.z * mix(vec3(1.0), rgb, c.y);
}

vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  const float e = 1.0e-10;
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}

// -----------------------------------------------------------------------------
//   Polar <-> cartesian
// -----------------------------------------------------------------------------
//   toPolar returns (radius, angle); angle is atan(y, x) in (-PI, PI].
//   fromPolar takes (radius, angle) and returns the cartesian point.
vec2 toPolar(vec2 p) {
  return vec2(length(p), atan(p.y, p.x));
}

vec2 fromPolar(vec2 rt) {
  return vec2(rt.x * cos(rt.y), rt.x * sin(rt.y));
}

// -----------------------------------------------------------------------------
//   Polynomial smooth minimum
// -----------------------------------------------------------------------------
//   IQ's quadratic smooth-min. `k` is the blend width (in the same units as
//   a and b); k -> 0 degrades to a hard min(a, b). Useful for blending SDFs.
float smin(float a, float b, float k) {
  // Guard k == 0 to avoid a divide-by-zero in the blend term.
  if (k <= 0.0) return min(a, b);
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}
