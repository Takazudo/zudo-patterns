// =============================================================================
//   maasai-bead-rows — Maasai beadwork rows, scrolling sideways (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_beadScroll.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate()
//     pixel-for-pixel: same normalized mapping, same hard floor() row bucket
//     (no mix() in the static branch), same alternating-row scroll direction
//     and the same round-bead mask (length(fract-0.5) < 0.5).
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   maasai-bead-rows.ts). Uniform list MUST match buildUniforms()'s return.

// Number of bead rows (rows * granularity, folded JS-side).
uniform float u_rows;

// Already-modulated horizontal bead offset (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate(). NO time math.
uniform float u_beadScroll;

// Beads per row (bead cell aspect along the row).
uniform float u_beadsPerRow;

// Bead roundness / inter-bead gap darkening.
uniform float u_beadGap;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float ry = (fragCoord.y - u_resolution.y * 0.5) / shortEdge * u_rows;
  float row = floor(ry);
  float fy = fract(ry) - 0.5;

  // Alternating rows counter-scroll for a woven shimmer.
  float dir = mod(mod(row, 2.0) + 2.0, 2.0) == 0.0 ? 1.0 : -1.0;

  float bx = (fragCoord.x - u_resolution.x * 0.5) / shortEdge * u_beadsPerRow + u_beadScroll * dir;
  float fx = fract(bx) - 0.5;

  float dist = sqrt(fx * fx + fy * fy);
  float shade = dist < 0.5 ? 1.0 : (1.0 - u_beadGap);

  float bandRaw = row;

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(ry));
  }

  outColor = vec4(min(rgb * shade, vec3(1.0)), 1.0);
}
