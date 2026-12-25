// =============================================================================
//   dentil-march — dentil cornice marching sideways (animated)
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
//     pixel-for-pixel. Both paths use the same cell mapping, the same fascia /
//     tooth / gap classification, and the same hard floor() bucketing — no mix()
//     in the static branch (the parts are discrete so the animated branch also
//     uses the hard bucket, matching the CPU integer metric).
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   dentil-march.ts). Uniform list MUST match buildUniforms()'s return.

// Dentil cells across the canvas width = 10 * granularity.
uniform float u_cells;

// Already-modulated horizontal march offset (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate() at march=0.
// NO time math.
uniform float u_march;

// Structural sliders (seedRandomize:false, not modulatable): tooth width and
// tooth height fractions.
uniform float u_toothWidth;
uniform float u_toothHeight;

// Dentil metric: 0 = fascia, 1 = tooth, 2 = gap. Mirrors dentilMetric() in .ts.
float dentilMetric(float cellX, float ny, float toothWidth, float toothHeight) {
  if (ny < 1.0 - toothHeight) return 0.0;
  float fx = cellX - floor(cellX);
  return fx < toothWidth ? 1.0 : 2.0;
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);

  float ny = mod(fragCoord.y / shortEdge, 1.0);
  float cellX = (fragCoord.x / shortEdge) * u_cells + u_march;

  float part = dentilMetric(cellX, ny, u_toothWidth, u_toothHeight);
  float band = part + floor(cellX);
  float bucketF = band;

  int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    rgb = paletteRGB(bucket);
  } else {
    // The dentil metric is discrete (fascia/tooth/gap); a palette mix would blur
    // the teeth, so the modulated branch reuses the same hard bucket. Motion is
    // supplied entirely by the host-resolved u_march translation.
    rgb = paletteRGB(bucket);
  }

  outColor = vec4(rgb, 1.0);
}
