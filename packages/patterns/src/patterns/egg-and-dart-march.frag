// =============================================================================
//   egg-and-dart-march — egg-and-dart molding marching sideways (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_march.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate()
//     pixel-for-pixel. Both paths use the same cell mapping, the same egg-and-
//     dart metric, and the same hard floor() bucketing — no mix() in the static
//     branch.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   egg-and-dart-march.ts). Uniform list MUST match buildUniforms()'s return.

// Molding cells across the canvas width = 6 * granularity.
uniform float u_cells;

// Already-modulated horizontal march offset (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate() at march=0.
// NO time math.
uniform float u_march;

// Structural sliders (seedRandomize:false, not modulatable): egg oval radius
// and the vertical squash of the egg.
uniform float u_eggRadius;
uniform float u_eggSquash;

// Egg-and-dart metric: oval egg distance min'd with a dart wedge. Mirrors
// eggDartMetric() in the .ts.
float eggDartMetric(float cellX, float cellY, float eggRadius, float eggSquash) {
  float fx = cellX - floor(cellX) - 0.5;
  float fy = cellY - 0.5;
  float egg = sqrt(fx * fx + (fy / eggSquash) * (fy / eggSquash)) - eggRadius;
  float dart = abs(fx) - (0.5 - abs(fy)) * 0.5;
  return min(egg, dart);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);

  float cellY = (fragCoord.y / shortEdge) * u_cells;
  float cellX = (fragCoord.x / shortEdge) * u_cells + u_march;

  float m = eggDartMetric(cellX, cellY, u_eggRadius, u_eggSquash);
  float band = floor(m * 20.0) + floor(cellX);
  float bucketF = band;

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(m * 20.0));
  }

  outColor = vec4(rgb, 1.0);
}
