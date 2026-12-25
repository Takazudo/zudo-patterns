// =============================================================================
//   grid-pulse-bloom — square grid whose cells pulse outward from center
//   GLSL Animated Patterns epic pgen#2934, batch-144 grids-lattices
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_pulsePhase.
//
//   CPU/GPU PARITY: integer floor-bucket math only (no sin-hash). When
//   u_modActive == 0.0 the GPU output matches the CPU generate() pixel-for-pixel.

// Cells across the short edge = BASE_CELLS * granularity.
uniform float u_cellCount;
// Already-modulated radial pulse phase (host-resolved). Neutral = 0.
uniform float u_pulsePhase;
// Ring band width (in cell rings) used to bucket the bloom.
uniform float u_ringWidth;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);

  // Cell index of this pixel (integer grid).
  float cell = shortEdge / max(u_cellCount, 1.0);
  vec2 gi = floor(fragCoord / cell);

  // Center cell in grid units.
  vec2 center = floor((u_resolution * 0.5) / cell);
  vec2 d = gi - center;

  // Chebyshev ring index from center (integer rings).
  float ring = max(abs(d.x), abs(d.y));

  // Bloom band: ring shifted by the host-resolved pulse phase, bucketed.
  float band = floor((ring + u_pulsePhase) / max(u_ringWidth, 1.0));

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract((ring + u_pulsePhase) / max(u_ringWidth, 1.0)));
  }

  outColor = vec4(rgb, 1.0);
}
