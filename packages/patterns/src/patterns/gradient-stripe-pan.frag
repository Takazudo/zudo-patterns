// =============================================================================
//   gradient-stripe-pan — gradient-filled stripes panning sideways (animated)
//   Batch 142 — stripes-lines +8 (animated), Basics Wave 1 (epic pgen#2934)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare.
//
//   NO TIME MATH — motion comes from host-resolved u_panPhase. The host runs
//   resolveModulatedParams BEFORE buildUniforms.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel (same band coord, same hard floor() bucketing,
//   same intra-band brightness ramp).

// Stripe band period in pixels = stripeWidth / granularity (folded host-side).
uniform float u_stripeScale;
// Intra-band gradient depth — brightness ramp across a stripe.
uniform float u_gradientDepth;
// Host-resolved pan offset. Neutral = 0 → static output. NO time math.
uniform float u_panPhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  float band = fragCoord.y / u_stripeScale + u_panPhase;
  float bucketF = floor(band);
  // Intra-band ramp 0→1, mapped to a brightness multiplier (gradient look).
  float frac = band - floor(band);
  float bright = 1.0 - u_gradientDepth * (1.0 - frac);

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), frac);
  }

  outColor = vec4(rgb * bright, 1.0);
}
