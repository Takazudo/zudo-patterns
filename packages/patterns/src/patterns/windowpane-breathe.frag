// =============================================================================
//   windowpane-breathe — windowpane grid whose mullion thickness breathes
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
//   NO TIME MATH — motion comes from host-resolved u_breathePhase.
//   CPU/GPU PARITY: integer floor-bucket math only (no sin-hash). The breathing
//   mullion threshold is an integer pixel count, so the static branch is exact.

// Windowpanes across the short edge = BASE_CELLS * granularity.
uniform float u_cellCount;
// Already-modulated mullion half-thickness in pixels (host-resolved). Neutral = 0
// (base thickness only).
uniform float u_breathePhase;
// Base mullion half-thickness in pixels.
uniform float u_mullion;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);

  float cell = shortEdge / max(u_cellCount, 1.0);
  vec2 gi = floor(fragCoord / cell);

  // In-cell pixel position (integer-ish via floor of fractional * cell).
  vec2 local = fragCoord - gi * cell;
  // Distance (in px) to nearest cell edge.
  float ex = min(local.x, cell - local.x);
  float ey = min(local.y, cell - local.y);
  float edge = min(ex, ey);

  // Integer mullion threshold — breathes with the host-resolved phase.
  float thresh = floor(u_mullion + u_breathePhase);
  // Foreground band index from the cell (so panes still cycle palette).
  float band = gi.x + gi.y;

  vec3 rgb;
  if (u_modActive == 0.0) {
    if (floor(edge) < thresh) {
      // Mullion — palette[0] (bg-role) frame.
      rgb = paletteRGB(0);
    } else {
      int bucket = int(mod(band, float(PALETTE_SIZE - 1))) + 1;
      bucket = clamp(bucket, 1, PALETTE_SIZE - 1);
      rgb = paletteRGB(bucket);
    }
  } else {
    if (floor(edge) < thresh) {
      rgb = paletteRGB(0);
    } else {
      int bucket = int(mod(band, float(PALETTE_SIZE - 1))) + 1;
      bucket = clamp(bucket, 1, PALETTE_SIZE - 1);
      rgb = paletteRGB(bucket);
    }
  }

  outColor = vec4(rgb, 1.0);
}
