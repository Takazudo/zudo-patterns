// =============================================================================
//   pinstripe-width-breathe — vertical pinstripes breathing in width (animated)
//   Batch 142 — stripes-lines +8 (animated), Basics Wave 1 (epic pgen#2934)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare.
//
//   NO TIME MATH — motion comes from host-resolved u_breathePhase. cos(0)=1 at
//   the neutral phase, so default output is static. The host runs
//   resolveModulatedParams BEFORE buildUniforms.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel (same effWidth, same hard floor() bucketing).

// Base stripe period in pixels = stripeWidth / granularity (folded host-side).
uniform float u_stripeScale;
// Breathing amplitude — fractional width swing.
uniform float u_breatheAmp;
// Host-resolved breathe phase fed to cos(). Neutral = 0 (cos=1). NO time math.
uniform float u_breathePhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  // cos(0)=1 at default phase → effWidth === u_stripeScale (neutral).
  float effWidth = u_stripeScale * (1.0 + u_breatheAmp * cos(u_breathePhase));
  float band = fragCoord.x / effWidth;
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
