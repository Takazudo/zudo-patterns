// =============================================================================
//   laurel-band-sway — laurel-wreath leaf band swaying (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_sway.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate()
//     pixel-for-pixel. Both paths use the same cell mapping, the same leaf-rib
//     distance metric, and the same hard floor() bucketing — no mix() in the
//     static branch.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   laurel-band-sway.ts). Uniform list MUST match buildUniforms()'s return.

// Leaf cells across the canvas width = 8 * granularity.
uniform float u_cells;

// Already-modulated sway phase (resolveModulatedParams ran host-side).
// Neutral = 0 → static output matching CPU generate() at sway=0. NO time math.
uniform float u_sway;

// Structural sliders (seedRandomize:false, not modulatable): leaf-pair count
// and the resting leaf tilt.
uniform float u_leaves;
uniform float u_tilt;

const float LB_TWO_PI = 6.28318530717958647692;

// Distance to the nearest angled laurel leaf rib in cell space. Mirrors
// leafMetric() in the .ts.
float leafMetric(float cellX, float ny, float tilt, float swayShear) {
  float fx = cellX - floor(cellX) - 0.5;
  float angle = tilt + swayShear;
  float side = ny < 0.5 ? -1.0 : 1.0;
  float dy = (ny - 0.5) * side;
  return abs(fx - dy * tan(angle));
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);

  float rowF = (fragCoord.y / shortEdge) * u_cells;
  float ny = rowF - floor(rowF);
  float nx = fragCoord.x / u_resolution.x;
  float cellX = nx * u_leaves;
  float swayShear = 0.4 * sin(nx * LB_TWO_PI + u_sway * LB_TWO_PI);

  float m = leafMetric(cellX, ny, u_tilt, swayShear);
  float band = floor(m * 18.0) + floor(cellX);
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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(m * 18.0));
  }

  outColor = vec4(rgb, 1.0);
}
