// =============================================================================
//   stripe-tick-scroll — stripes scrolling in discrete ticks (animated)
//   Batch 142 — stripes-lines +8 (animated), Basics Wave 1 (epic pgen#2934)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare.
//
//   NO TIME MATH — motion comes from host-resolved u_scrollPhase, quantized to
//   discrete ticks. The host runs resolveModulatedParams BEFORE buildUniforms.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel (same tick quantization, same hard floor()).

// Stripe band period in pixels = stripeWidth / granularity (folded host-side).
uniform float u_stripeScale;
// Ticks per band — discrete steps the scroll snaps to per stripe.
uniform float u_ticks;
// Host-resolved scroll offset (pre-quantization). Neutral = 0. NO time math.
uniform float u_scrollPhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Quantize the scroll offset into discrete ticks. floor(0)=0 ⇒ neutral.
  float tickOffset = floor(u_scrollPhase * u_ticks) / u_ticks;

  float band = fragCoord.y / u_stripeScale + tickOffset;
  float bucketF = floor(band);

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Ticking motion is already discrete; keep hard buckets so each tick lands
    // on a clean color (no inter-tick blur).
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  }

  outColor = vec4(rgb, 1.0);
}
