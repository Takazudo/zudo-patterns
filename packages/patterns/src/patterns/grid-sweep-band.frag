// =============================================================================
//   grid-sweep-band — grid with a highlight band that sweeps across columns
//   GLSL Animated Patterns epic pgen#2934, batch-144 grids-lattices
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by the loader (precision, uniforms, transform, hash, noise2d, fbm,
//   palette, helpers2) — DO NOT redeclare. `transform` provides patternFragCoord().
//
//   Standard uniforms (from lib/uniforms.glsl): u_resolution, u_seed,
//   u_palette[24], v_uv, outColor, u_modActive. u_timeSec available but MUST NOT
//   be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_sweepPhase.
//   CPU/GPU PARITY: integer floor-bucket math only (no sin-hash). The highlight
//   test is an integer band comparison, so the static branch is exact.

// Grid cells across the short edge = BASE_CELLS * granularity.
uniform float u_cellCount;
// Already-modulated sweep position in columns (host-resolved). Neutral = 0.
uniform float u_sweepPhase;
// Highlight band width in columns.
uniform float u_sweepWidth;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);

  float cell = shortEdge / max(u_cellCount, 1.0);
  vec2 gi = floor(fragCoord / cell);

  // Total columns across the wide edge → the sweep wraps modulo this count.
  float cols = floor(u_resolution.x / cell) + 1.0;
  // Distance of this column from the swept band head, wrapped.
  float head = floor(mod(u_sweepPhase, cols));
  float dist = mod(gi.x - head + cols, cols);
  bool lit = dist < u_sweepWidth;

  // Base palette band from the cell coordinate (so the grid still reads).
  float baseBand = gi.x + gi.y;

  vec3 rgb;
  if (u_modActive == 0.0) {
    if (lit) {
      int bucket = int(mod(baseBand, float(PALETTE_SIZE - 1))) + 1;
      bucket = clamp(bucket, 1, PALETTE_SIZE - 1);
      rgb = paletteRGB(bucket);
    } else {
      rgb = paletteRGB(0);
    }
  } else {
    if (lit) {
      int bucket = int(mod(baseBand, float(PALETTE_SIZE - 1))) + 1;
      bucket = clamp(bucket, 1, PALETTE_SIZE - 1);
      rgb = paletteRGB(bucket);
    } else {
      rgb = paletteRGB(0);
    }
  }

  outColor = vec4(rgb, 1.0);
}
