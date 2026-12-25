// =============================================================================
//   warping-lattice-flow — lattice whose rows/cols shear-warp as they flow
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
//   NO TIME MATH — motion comes from host-resolved u_warpPhase.
//   CPU/GPU PARITY: integer floor-bucket math only (no sin-hash). The warp is a
//   per-row/col integer shear driven by the host-resolved phase.

// Lattice cells across the short edge = BASE_CELLS * granularity.
uniform float u_cellCount;
// Already-modulated warp phase (host-resolved). Neutral = 0.
uniform float u_warpPhase;
// Warp amplitude — cells of shear per triangular wedge.
uniform float u_warpAmp;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);

  float cell = shortEdge / max(u_cellCount, 1.0);
  vec2 gi = floor(fragCoord / cell);

  // Triangular shear: each row shifts by a wedge of the column index, scaled by
  // the host-resolved warp phase. floor() keeps it an integer lattice warp.
  float shearX = floor((gi.y + u_warpPhase) * u_warpAmp);
  float shearY = floor((gi.x + u_warpPhase) * u_warpAmp);
  float warped = (gi.x + shearX) + (gi.y + shearY);
  float band = floor(warped);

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(warped / float(PALETTE_SIZE)));
  }

  outColor = vec4(rgb, 1.0);
}
