// =============================================================================
//   palmette-shimmer-band — palmette frieze with a travelling shimmer (animated)
//   Cultural Patterns +20 Wave 5, classical-heritage family, sub pgen#3001
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   prepends standard lib chunks — DO NOT redeclare. The `transform` chunk
//   provides patternFragCoord() for pixel-space coordinates.
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_shimmer.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate()
//     pixel-for-pixel. Both paths use the same cell mapping, the same radial fan
//     metric, and the same hard floor() bucketing — no mix() in the static
//     branch.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   palmette-shimmer-band.ts). Uniform list MUST match buildUniforms()'s return.

// Palmette cells across the canvas width = 7 * granularity.
uniform float u_cells;

// Already-modulated shimmer phase (resolveModulatedParams ran host-side).
// Neutral = 0 → static output matching CPU generate() at shimmer=0. NO time math.
uniform float u_shimmer;

// Structural sliders (seedRandomize:false, not modulatable): palmette lobe
// count and the radial fan spread.
uniform float u_lobes;
uniform float u_spread;

const float PS_TWO_PI = 6.28318530717958647692;

// Radial palmette fan metric in cell space. Mirrors palmetteMetric() in the .ts.
float palmetteMetric(float cellX, float cellY, float lobes, float spread) {
  float fx = cellX - floor(cellX);
  float fy = cellY - floor(cellY);
  float dx = fx - 0.5;
  float fan = atan(fy, abs(dx) + 1e-4);
  float r = sqrt(dx * dx + fy * fy);
  return fan * lobes + r * spread;
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);

  float cellY = (fragCoord.y / shortEdge) * u_cells;
  float cellX = (fragCoord.x / shortEdge) * u_cells;

  float metric = palmetteMetric(cellX, cellY, u_lobes, u_spread);
  float band = metric / PS_TWO_PI + u_shimmer + floor(cellX);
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
