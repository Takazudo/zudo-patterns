// =============================================================================
//   tuareg-cross-grid — Tuareg Agadez-cross lattice, scrolling (animated)
//   Cultural Patterns +20 epic pgen#2959, Wave 5 sub pgen#2995 (African & Tribal)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   prepends standard lib chunks (precision, uniforms, transform, hash, noise2d,
//   fbm, palette, helpers2) — DO NOT redeclare. The `transform` chunk provides
//   patternFragCoord().
//
//   Standard uniforms available (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_crossScroll.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate()
//     pixel-for-pixel: same normalized mapping, same hard floor() lattice bucket
//     (no mix() in the static branch), same cross-arm mask
//     (abs(fract(g)-0.5) ≡ Math.abs(g-floor(g)-0.5)) and corner shade.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   tuareg-cross-grid.ts). Uniform list MUST match buildUniforms()'s return.

// Number of cross cells (crosses * granularity, folded JS-side).
uniform float u_crosses;

// Already-modulated diagonal lattice offset (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate(). NO time math.
uniform float u_crossScroll;

// Arm thickness of the cross glyph (fraction of the cell half-width).
uniform float u_armWidth;

// Corner darkening — contrast of the cross silhouette against the cell ground.
uniform float u_cornerDark;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float gx = (fragCoord.x - u_resolution.x * 0.5) / shortEdge * u_crosses + u_crossScroll;
  float gy = (fragCoord.y - u_resolution.y * 0.5) / shortEdge * u_crosses + u_crossScroll;

  float col = floor(gx);
  float row = floor(gy);
  float fx = abs(fract(gx) - 0.5);
  float fy = abs(fract(gy) - 0.5);

  float bandRaw = col + row;
  bool onCross = fx < u_armWidth || fy < u_armWidth;
  float shade = onCross ? 1.0 : (1.0 - u_cornerDark);

  // §6 u_modActive gate: static output uses hard floor() (byte-stable vs CPU);
  // modulated output may interpolate between adjacent palette buckets.
  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(mod(bandRaw, float(PALETTE_SIZE)) + float(PALETTE_SIZE), float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(mod(bandRaw, float(PALETTE_SIZE)) + float(PALETTE_SIZE), float(PALETTE_SIZE)));
    int i1 = int(mod(mod(bandRaw + 1.0, float(PALETTE_SIZE)) + float(PALETTE_SIZE), float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(gx + gy));
  }

  outColor = vec4(min(rgb * shade, vec3(1.0)), 1.0);
}
