// =============================================================================
//   stripe-hue-cycle — fixed stripes whose colors cycle (animated)
//   Batch 142 — stripes-lines +8 (animated), Basics Wave 1 (epic pgen#2934)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare.
//
//   NO TIME MATH — motion comes from host-resolved u_huePhase, added to the
//   PALETTE INDEX (not the geometry) so the bars stay fixed while colors rotate.
//   The host runs resolveModulatedParams BEFORE buildUniforms.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel (same stripe index, same floor(huePhase) offset).

// Stripe band period in pixels = stripeWidth / granularity (folded host-side).
uniform float u_stripeScale;
// Diagonal tilt of the bars. 0 = vertical stripes.
uniform float u_tilt;
// Host-resolved palette-index offset. Neutral = 0. NO time math.
uniform float u_huePhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Geometric band stays fixed; u_huePhase shifts the palette index only.
  float stripeIndex = floor((fragCoord.x + fragCoord.y * u_tilt) / u_stripeScale);

  vec3 rgb;
  if (u_modActive == 0.0) {
    float bucketF = stripeIndex + floor(u_huePhase);
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent palette colors for a
    // continuous hue glide through each fixed bar.
    float baseF = stripeIndex + floor(u_huePhase);
    int i0 = int(mod(baseF, float(PALETTE_SIZE)));
    int i1 = int(mod(baseF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(u_huePhase));
  }

  outColor = vec4(rgb, 1.0);
}
