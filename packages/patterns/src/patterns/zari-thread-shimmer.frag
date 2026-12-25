// =============================================================================
//   zari-thread-shimmer — diagonal zari brocade threads shimmering (animated)
//   indian-sea family, batch basic-184 (pgen#2997)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   prepends standard lib chunks (precision, uniforms, transform, hash, noise2d,
//   fbm, palette, helpers2) — DO NOT redeclare. The `transform` chunk provides
//   patternFragCoord() for pixel-space coordinates.
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_shimmerPhase.
//   The host runs resolveModulatedParams BEFORE buildUniforms, so u_shimmerPhase
//   already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel — same diagonal band mapping, same hard floor()
//   bucket, no mix() in the static branch.

uniform float u_bands;         // BASE_BANDS * granularity
uniform float u_shimmerPhase;  // host-resolved shimmer phase (neutral 0)
uniform float u_threadDuty;    // thread duty cycle fraction of each band
uniform float u_weaveSlant;    // diagonal weave slant (y skew of band index)
uniform float u_colorRate;     // palette bands per thread band

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 uv = (fragCoord / shortEdge) * u_bands;

  float bandCoord = uv.x + uv.y * u_weaveSlant;
  float bandIdx = floor(bandCoord);
  float bandFrac = bandCoord - bandIdx;

  vec3 rgb;
  if (bandFrac <= u_threadDuty) {
    float bandF = floor(bandIdx * u_colorRate + u_shimmerPhase);
    if (u_modActive == 0.0) {
      int bucket = int(mod(bandF, float(PALETTE_SIZE)));
      bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
      rgb = paletteRGB(bucket);
    } else {
      int i0 = int(mod(bandF, float(PALETTE_SIZE)));
      int i1 = int(mod(bandF + 1.0, float(PALETTE_SIZE)));
      i0 = clamp(i0, 0, PALETTE_SIZE - 1);
      i1 = clamp(i1, 0, PALETTE_SIZE - 1);
      rgb = mix(paletteRGB(i0), paletteRGB(i1),
                fract(bandIdx * u_colorRate + u_shimmerPhase));
    }
  } else {
    rgb = paletteRGB(0);
  }

  outColor = vec4(rgb, 1.0);
}
