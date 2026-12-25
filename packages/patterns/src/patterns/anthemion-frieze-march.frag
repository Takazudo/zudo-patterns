// =============================================================================
//   anthemion-frieze-march — Greek palmette frieze marching sideways (animated)
//   Cultural Patterns +20 Wave 5, classical-heritage family, sub pgen#3001
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord() for
//   pixel-space coordinates.
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved
//   u_friezeScroll. The host (use-gpu-canvas) runs resolveModulatedParams
//   BEFORE calling buildUniforms, so u_friezeScroll already holds the
//   per-frame value.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 (no active modulation), the GPU output must match
//     the CPU generate() output pixel-for-pixel. Both paths use the same frieze
//     cell mapping, the same anthemion fan metric, and the same hard floor()
//     bucketing — no mix() in the static branch.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   anthemion-frieze-march.ts). Uniform list MUST match buildUniforms()'s return.

// Frieze cells across the canvas width = 6 * granularity.
uniform float u_cells;

// Already-modulated horizontal march offset (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate() at
// friezeScroll=0. The shader contains NO time math.
uniform float u_friezeScroll;

// Structural sliders (seedRandomize:false, not modulatable). Threaded
// identically to generate(): number of palmette lobes and the vertical band
// density of the frieze.
uniform float u_lobes;
uniform float u_bandDensity;

const float AF_TWO_PI = 6.28318530717958647692;

// Anthemion fan metric: alternating up/down palmette lobes in cell space.
// Mirrors anthemionMetric() in the .ts.
float anthemionMetric(float cellX, float cellY, float lobes) {
  float fx = cellX - floor(cellX);
  float fy = cellY - floor(cellY);
  float dx = fx - 0.5;
  float fan = atan(fy, abs(dx) + 1e-4);
  float r = sqrt(dx * dx + fy * fy);
  return fan * lobes + r * 6.0;
}

void main() {
  // patternFragCoord() (lib/transform.glsl) returns pixel-space coordinates
  // after applying the layer's pattern-param transform. Use this rather than
  // v_uv * u_resolution for correct transform support.
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);

  // Frieze cell coordinate. Mirrors CPU normalization in generate().
  float cellY = mod((fragCoord.y / shortEdge) * u_cells * (u_bandDensity / 3.5), 1.0);
  float cellX = (fragCoord.x / shortEdge) * u_cells + u_friezeScroll;

  float metric = anthemionMetric(cellX, cellY, u_lobes);
  float band = metric / AF_TWO_PI + floor(cellX);
  float bucketF = floor(band);

  // §6 u_modActive gate: static output uses hard floor() (byte-stable vs CPU);
  // modulated output may interpolate between adjacent palette buckets for a
  // smoother sideways march.
  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent palette buckets.
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
  }

  outColor = vec4(rgb, 1.0);
}
