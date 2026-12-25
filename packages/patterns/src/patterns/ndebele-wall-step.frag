// =============================================================================
//   ndebele-wall-step — stepped Ndebele wall gables, marching (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_stepScroll.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate()
//     pixel-for-pixel: same normalized mapping, same hard floor() bucketing
//     (no mix() in the static branch) and the same outline shade.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   ndebele-wall-step.ts). Uniform list MUST match buildUniforms()'s return.

// Number of stepped gable blocks (blocks * granularity, folded JS-side).
uniform float u_blocks;

// Already-modulated horizontal staircase offset (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate(). NO time math.
uniform float u_stepScroll;

// Staircase rise — columns the seam shifts per row of blocks.
uniform float u_stairRise;

// Black-outline darkening between adjacent gable blocks.
uniform float u_outline;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float ux = (fragCoord.x - u_resolution.x * 0.5) / shortEdge + 0.5;
  float uy = (fragCoord.y - u_resolution.y * 0.5) / shortEdge + 0.5;

  float row = floor(uy * u_blocks);
  float col = floor(ux * u_blocks + row * u_stairRise + u_stepScroll);

  float bandRaw = col + row;
  float parity = mod(mod(col + row, 2.0) + 2.0, 2.0);
  float shade = parity == 0.0 ? 1.0 : (1.0 - u_outline);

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(ux * u_blocks + row * u_stairRise + u_stepScroll));
  }

  outColor = vec4(min(rgb * shade, vec3(1.0)), 1.0);
}
