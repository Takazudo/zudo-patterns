// =============================================================================
//   nebula-drift-haze — slow drifting fbm haze (animated)
//   Foundations family, animated batch basic-141 (pgen#2936)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. `transform` provides patternFragCoord(); `fbm` provides
//   fbm(); `palette` provides paletteRGB() and PALETTE_SIZE.
//
//   Standard uniforms (from lib/uniforms.glsl): u_resolution, u_seed,
//     u_palette[24], v_uv, outColor, u_modActive. u_timeSec is available but
//     MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_driftPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output mirrors CPU
//   generate(): same fbm haze, same contrast shaping, same hard floor() band
//   bucketing — no mix() in the static branch.
//
//   Pattern-specific uniforms (bound by buildUniforms() in nebula-drift-haze.ts);
//   the list MUST match buildUniforms()'s return value 1:1.

uniform float u_hazeScale;   // fbm sample scale = hazeScale * granularity
uniform float u_bands;       // number of palette bands
uniform float u_contrast;    // haze contrast (pow exponent)
uniform float u_driftPhase;  // host-resolved diagonal drift, neutral = 0

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);

  // Diagonal drift offset from the host-resolved phase.
  float dx = cos(u_driftPhase) * 0.5;
  float dy = sin(u_driftPhase) * 0.5;

  vec2 uv = (fragCoord / shortEdge) * u_hazeScale + vec2(dx, dy);

  float n = fbm(uv, 5.0) * 0.5 + 0.5;
  float shaped = clamp(pow(n, u_contrast), 0.0, 1.0);
  float bucketF = floor(shaped * u_bands);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard band pick, must match CPU generate().
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth blend between adjacent bands.
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(shaped * u_bands));
  }

  outColor = vec4(rgb, 1.0);
}
