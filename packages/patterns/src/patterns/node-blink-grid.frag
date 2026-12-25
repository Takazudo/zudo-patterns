// =============================================================================
//   node-blink-grid — lattice of nodes that blink on/off in marching waves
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
//   NO TIME MATH — motion comes from host-resolved u_blinkPhase.
//   CPU/GPU PARITY: integer floor-bucket math only (no sin-hash). The on/off
//   decision is an integer parity test, so the static branch is exact.

// Nodes across the short edge = BASE_CELLS * granularity.
uniform float u_cellCount;
// Already-modulated blink phase (host-resolved, integer steps). Neutral = 0.
uniform float u_blinkPhase;
// Node radius as a fraction of the half-cell (0..1).
uniform float u_nodeRadius;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);

  float cell = shortEdge / max(u_cellCount, 1.0);
  vec2 gi = floor(fragCoord / cell);

  // In-cell offset from center, in half-cell units (0..1 at edges).
  vec2 local = (fragCoord - gi * cell) / cell - 0.5;
  float r = max(abs(local.x), abs(local.y)) * 2.0;
  bool inNode = r < u_nodeRadius;

  // Marching blink index: nodes light up in diagonal waves.
  float wave = floor(gi.x + gi.y + u_blinkPhase);
  // Palette band for a lit node.
  float band = wave;
  // Parity: only even waves are "on".
  bool lit = mod(wave, 2.0) < 0.5;

  vec3 rgb;
  if (u_modActive == 0.0) {
    if (inNode && lit) {
      int bucket = int(mod(band, float(PALETTE_SIZE - 1))) + 1;
      bucket = clamp(bucket, 1, PALETTE_SIZE - 1);
      rgb = paletteRGB(bucket);
    } else {
      rgb = paletteRGB(0);
    }
  } else {
    if (inNode && lit) {
      int bucket = int(mod(band, float(PALETTE_SIZE - 1))) + 1;
      bucket = clamp(bucket, 1, PALETTE_SIZE - 1);
      rgb = paletteRGB(bucket);
    } else {
      rgb = paletteRGB(0);
    }
  }

  outColor = vec4(rgb, 1.0);
}
