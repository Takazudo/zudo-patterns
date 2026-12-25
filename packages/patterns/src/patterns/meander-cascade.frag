// =============================================================================
//   meander-cascade — Greek key-fret lattice cascading downward (animated)
//   Cultural Patterns +20 Wave 5, classical-heritage family, sub pgen#3001
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   prepends standard lib chunks (precision, uniforms, transform, hash, noise2d,
//   fbm, palette, helpers2) — DO NOT redeclare. The `transform` chunk provides
//   patternFragCoord() for pixel-space coordinates.
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_cascade.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate()
//     pixel-for-pixel. Both paths use the same cell mapping, the same folded
//     fret metric, and the same hard floor() bucketing — no mix() in the static
//     branch.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   meander-cascade.ts). Uniform list MUST match buildUniforms()'s return.

// Meander cells across the canvas width = 5 * granularity.
uniform float u_cells;

// Already-modulated vertical cascade offset (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate() at cascade=0.
// The shader contains NO time math.
uniform float u_cascade;

// Structural sliders (seedRandomize:false, not modulatable). Threaded
// identically to generate(): fret turn count and the band width.
uniform float u_frets;
uniform float u_bandWidth;

// Triangle-wave fold in [0,1]. Mirrors tri() in the .ts.
float triFold(float v) {
  float f = v - floor(v);
  return f < 0.5 ? f * 2.0 : (1.0 - f) * 2.0;
}

// Key-fret metric: folded right-angle path through the cell. Mirrors fretMetric().
float fretMetric(float cellX, float cellY, float frets) {
  float tx = triFold(cellX * frets);
  float ty = triFold(cellY * frets);
  return max(tx, ty);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);

  float cellY = (fragCoord.y / shortEdge) * u_cells + u_cascade;
  float cellX = (fragCoord.x / shortEdge) * u_cells;

  float m = fretMetric(cellX, cellY, u_frets);
  float band = floor(m / max(u_bandWidth, 1e-4)) + floor(cellY);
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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(m / max(u_bandWidth, 1e-4)));
  }

  outColor = vec4(rgb, 1.0);
}
