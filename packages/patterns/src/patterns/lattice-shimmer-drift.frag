// =============================================================================
//   lattice-shimmer-drift — diagonal lattice whose bands shimmer-drift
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
//   NO TIME MATH — motion comes from host-resolved u_driftPhase.
//   CPU/GPU PARITY: integer floor-bucket math only (no sin-hash).

// Lattice cells across the short edge = BASE_CELLS * granularity.
uniform float u_cellCount;
// Already-modulated diagonal drift phase (host-resolved). Neutral = 0.
uniform float u_driftPhase;
// Diagonal skew: how many cells the lattice shears per row.
uniform float u_skew;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);

  float cell = shortEdge / max(u_cellCount, 1.0);
  vec2 gi = floor(fragCoord / cell);

  // Diagonal lattice coordinate: x sheared by row count * skew, plus drift.
  float diag = gi.x + gi.y * u_skew + u_driftPhase;
  float band = floor(diag);

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(band, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(band, float(PALETTE_SIZE)));
    int i1 = int(mod(band + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(diag));
  }

  outColor = vec4(rgb, 1.0);
}
