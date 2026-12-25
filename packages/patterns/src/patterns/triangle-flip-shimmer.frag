// =============================================================================
//   triangle-flip-shimmer — flipping triangular grid (animated)
//   Basics Wave 1 epic pgen#2934, batch-146 (triangles-diamonds)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The loader prepends
//   standard lib chunks (precision, uniforms, transform, hash, noise2d, fbm,
//   palette, helpers2) — DO NOT redeclare. patternFragCoord() gives pixel coords.
//
//   NO TIME MATH — motion comes from host-resolved u_flipPhase (the host runs
//   resolveModulatedParams BEFORE buildUniforms). u_timeSec must NOT be used.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel — same lattice scale, same hard floor() bucket.
//
//   Uniform list MUST match buildUniforms()'s return in triangle-flip-shimmer.ts.

uniform float u_cellScale;   // cellCount / granularity — lattice cells across short edge
uniform float u_flipPhase;   // host-resolved band scroll; neutral = 0
uniform float u_bandStep;    // palette advance per column index

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float ux = (fragCoord.x / shortEdge) * u_cellScale;
  float uy = (fragCoord.y / shortEdge) * u_cellScale;

  float cellX = floor(ux);
  float cellY = floor(uy);
  float lx = ux - cellX;
  float ly = uy - cellY;

  // Alternating diagonal per cell decides which triangle half we're in.
  float flipDiag = mod(cellX + cellY, 2.0);
  float tri = (flipDiag < 0.5)
    ? ((lx + ly < 1.0) ? 0.0 : 1.0)
    : ((lx < ly) ? 0.0 : 1.0);

  float band = cellX * u_bandStep + cellY + tri + u_flipPhase;
  float bucketF = floor(band);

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
