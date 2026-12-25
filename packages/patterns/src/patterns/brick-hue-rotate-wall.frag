// =============================================================================
//   brick-hue-rotate-wall — running-bond brick wall, palette cycles per brick
//   (animated) — Structure +20 epic pgen#2956, batch basic-154 sub pgen#2964
// =============================================================================
//
//   User-source half of the assembled fragment shader. The loader prepends the
//   standard lib (precision, uniforms, transform, hash, noise2d, fbm, palette,
//   helpers2) — DO NOT redeclare. patternFragCoord() comes from the transform
//   chunk.
//
//   u_timeSec is available from the lib but MUST NOT be used for motion.
//   NO TIME MATH — motion comes from host-resolved u_huePhase (the host runs
//   resolveModulatedParams BEFORE buildUniforms). When u_modActive == 0.0 the
//   GPU output must match CPU generate() pixel-for-pixel (hard floor()).

// Already-modulated hue-cycle phase. Neutral = 0 → static. NO time math.
uniform float u_huePhase;

// Structural sliders, threaded identically to generate().
uniform float u_brickScale;   // bricks across the short edge
uniform float u_aspect;       // brick width:height ratio
uniform float u_groutWidth;   // grout fraction of a cell

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);

  // Cell height from brick count across short edge; width = height * aspect.
  float cellH = shortEdge / u_brickScale;
  float cellW = cellH * u_aspect;

  float row = floor(fragCoord.y / cellH);
  // Running bond: shift odd rows by half a brick.
  float shift = mod(row, 2.0) * 0.5 * cellW;
  float col = floor((fragCoord.x + shift) / cellW);

  // Grout test — within the grout band draw background (palette 0).
  float fx = fract((fragCoord.x + shift) / cellW);
  float fy = fract(fragCoord.y / cellH);
  bool grout = fx < u_groutWidth || fy < u_groutWidth;

  // Per-brick band index plus the host-resolved hue phase.
  float band = row + col + u_huePhase;
  float bucketF = floor(band);

  vec3 rgb;
  if (grout) {
    rgb = paletteRGB(0);
  } else if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE - 1)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 2) + 1;
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(bucketF, float(PALETTE_SIZE - 1)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE - 1)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 2) + 1;
    i1 = clamp(i1, 0, PALETTE_SIZE - 2) + 1;
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
  }

  outColor = vec4(rgb, 1.0);
}
