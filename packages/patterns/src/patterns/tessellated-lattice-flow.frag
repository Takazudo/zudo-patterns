// =============================================================================
//   tessellated-lattice-flow — interlaced tessellation lattice flowing (animated)
//   Cultural Patterns +20 Wave 5, batch basic-180, sub pgen#2993 (islamic-arabesque)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//
//   Standard uniforms (from lib/uniforms.glsl): u_resolution, u_seed,
//     u_palette[24], v_uv, outColor, u_modActive. u_timeSec is available but
//     MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_flowOffset. The host runs
//   resolveModulatedParams BEFORE buildUniforms, so it already holds the
//   per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel (same lattice tiling, same hard floor() bucket).

uniform float u_latticeK;   // latticeDensity * granularity
uniform float u_flowOffset; // host-resolved diagonal flow (neutral 0)
uniform float u_edgeBands;  // concentric edge bands per tile
uniform float u_diamondMix; // square↔diamond tile blend

// Per-tile interlace metric — chebyshev (square) ↔ manhattan (diamond) blend.
float tileMetric(float fx, float fy, float diamondMix) {
  float cx = abs(fx - 0.5);
  float cy = abs(fy - 0.5);
  float cheb = max(cx, cy);
  float manh = (cx + cy) * 0.70710678;
  return cheb * (1.0 - diamondMix) + manh * diamondMix;
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 uv = (fragCoord - u_resolution * 0.5) / shortEdge;

  // Flow shifts the lattice along the diagonal before tiling.
  float lx = uv.x * u_latticeK + u_flowOffset;
  float ly = uv.y * u_latticeK + u_flowOffset;

  float fx = lx - floor(lx);
  float fy = ly - floor(ly);

  float metric = tileMetric(fx, fy, u_diamondMix);
  float bucketF = floor(metric * 2.0 * u_edgeBands);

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(metric * 2.0 * u_edgeBands));
  }

  outColor = vec4(rgb, 1.0);
}
