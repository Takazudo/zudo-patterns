// =============================================================================
//   recursive-square-spiral-drift — recursive square subdivision spiral (animated)
//   Fractals & L-Systems +8 animated (epic pgen#2957, sub pgen#2973), batch basic-162
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   prepends standard lib chunks (precision, uniforms, transform, hash, noise2d,
//   fbm, palette, helpers2) — DO NOT redeclare. patternFragCoord() gives
//   pixel-space coords after the layer's pattern-param transform.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_driftPhase.
//   The host runs resolveModulatedParams BEFORE buildUniforms, so u_driftPhase
//   already holds the per-frame value (neutral 0 → static output).
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output byte-matches CPU
//   generate(): same recursive square-fold metric, same hard floor() bucketing.

uniform float u_driftPhase;    // host-resolved phase offset (neutral 0)
uniform float u_squareScale;   // base spatial scale = squareBase * granularity
uniform float u_depth;         // number of recursive square subdivisions
uniform float u_driftGain;     // band-density gain per accumulated metric

// One recursive square fold: rotate by a fixed spiral angle then fold into a
// recentered unit square and scale up — the self-similar square-subdivision
// spiral. Mirrors the CPU squareFold().
vec2 squareFold(vec2 p) {
  // Rotate by ~15° (spiral drift angle).
  float c = 0.96592583;
  float s = 0.25881905;
  vec2 r = vec2(p.x * c - p.y * s, p.x * s + p.y * c);
  // Fold into [-0.5,0.5]^2 cell, then scale up to expose the next square.
  r = abs(r) - 0.5;
  return r * 1.8;
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;
  p *= u_squareScale;

  int depth = int(u_depth);
  float metric = 0.0;
  vec2 q = p;
  for (int i = 0; i < 12; i++) {
    if (i >= depth) break;
    q = squareFold(q);
    metric += length(q);
  }

  float band = metric * u_driftGain + u_driftPhase;
  float bucketF = floor(band);

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
  }

  outColor = vec4(rgb, 1.0);
}
