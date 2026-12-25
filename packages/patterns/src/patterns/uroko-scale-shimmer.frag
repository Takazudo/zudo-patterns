// =============================================================================
//   uroko-scale-shimmer — Japanese fish-scale (uroko) triangles with a
//   travelling brightness shimmer (animated)
//   Cultural Patterns +20, Wave 5 — japanese-manga batch-178 (pgen#2991)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//
//   Standard uniforms available (from lib/uniforms.glsl — for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_shimmer.
//     The host runs resolveModulatedParams BEFORE buildUniforms, so u_shimmer
//     already holds the per-frame value. Neutral = 0 → static output.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel — same uroko triangle tiling, same hard floor()
//   bucketing, no mix() in the static branch.

// Travelling shimmer phase added to the scale-row coordinate (host-resolved).
uniform float u_shimmer;
// Scale tile size in px (cellSize / granularity folded host-side).
uniform float u_tileSize;
// Brightness amplitude of the shimmer band (0 = flat).
uniform float u_shimmerAmp;
// Palette-index stride between adjacent scale rows.
uniform float u_rowStride;

void main() {
  vec2 fragCoord = patternFragCoord();

  float tile = max(u_tileSize, 1.0);
  // Uroko scales are a brick-offset triangle grid. Each row is half-offset.
  float row = floor(fragCoord.y / tile);
  float xoff = fragCoord.x + mod(row, 2.0) * tile * 0.5;
  float col = floor(xoff / tile);

  // Local coords within the tile, centered.
  float lx = (xoff / tile - col) - 0.5;
  float ly = (fragCoord.y / tile - row);
  // Triangular scale: a downward chevron. abs(lx)*2 gives the V boundary.
  float scale = step(abs(lx) * 2.0, ly);

  // Base palette bucket from row/col + the shimmer travel.
  float bandRaw = row * u_rowStride + col + scale + u_shimmer;
  float bucketF = floor(bandRaw);

  // Shimmer brightness wave travels along rows.
  float wave = 0.5 + 0.5 * sin((row + u_shimmer) * 1.5);
  float bright = 1.0 - u_shimmerAmp + u_shimmerAmp * wave;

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(bandRaw));
  }

  outColor = vec4(rgb * bright, 1.0);
}
