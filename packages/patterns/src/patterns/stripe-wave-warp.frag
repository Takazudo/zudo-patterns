// =============================================================================
//   stripe-wave-warp — vertical stripes warped by a traveling sine (animated)
//   Batch 142 — stripes-lines +8 (animated), Basics Wave 1 (epic pgen#2934)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare.
//
//   NO TIME MATH — motion comes from host-resolved u_warpPhase (added inside the
//   sine). The host runs resolveModulatedParams BEFORE buildUniforms.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel (same sine displacement, same hard floor()).

// Stripe band period in pixels = stripeWidth / granularity (folded host-side).
uniform float u_stripeScale;
// Warp amplitude in pixels — sideways stripe sway.
uniform float u_warpAmp;
// Warp frequency — vertical wave count over canvas height.
uniform float u_warpFreq;
// Host-resolved warp phase (inside the sine). Neutral = 0. NO time math.
uniform float u_warpPhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Sideways displacement travels down the stripes as u_warpPhase advances.
  float warp = u_warpAmp * sin(fragCoord.y * u_warpFreq + u_warpPhase);
  float band = (fragCoord.x + warp) / u_stripeScale;
  float bucketF = floor(band);

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
  }

  outColor = vec4(rgb, 1.0);
}
