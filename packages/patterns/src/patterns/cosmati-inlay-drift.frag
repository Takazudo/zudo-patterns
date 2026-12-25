// =============================================================================
//   cosmati-inlay-drift — Cosmatesque inlay tiles with drifting bands (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_drift.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate()
//     pixel-for-pixel. Both paths use the same cell mapping, the same Chebyshev
//     ring metric, and the same hard floor() bucketing — no mix() in the static
//     branch.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   cosmati-inlay-drift.ts). Uniform list MUST match buildUniforms()'s return.

// Inlay cells across the canvas width = 5 * granularity.
uniform float u_cells;

// Already-modulated diagonal drift offset (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate() at drift=0.
// NO time math.
uniform float u_drift;

// Structural sliders (seedRandomize:false, not modulatable): concentric ring
// count and the inlay twist rotation.
uniform float u_rings;
uniform float u_twist;

// Chebyshev ring distance to cell center, with optional twist. Mirrors
// inlayMetric() in the .ts.
float inlayMetric(float cellX, float cellY, float twist) {
  float fx = cellX - floor(cellX) - 0.5;
  float fy = cellY - floor(cellY) - 0.5;
  float c = cos(twist);
  float s = sin(twist);
  float rx = fx * c - fy * s;
  float ry = fx * s + fy * c;
  return max(abs(rx), abs(ry));
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);

  float cellY = (fragCoord.y / shortEdge) * u_cells;
  float cellX = (fragCoord.x / shortEdge) * u_cells;

  float m = inlayMetric(cellX, cellY, u_twist);
  float cellIdx = floor(cellX) + floor(cellY);
  float band = floor(m * 2.0 * u_rings) + u_drift + cellIdx;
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
