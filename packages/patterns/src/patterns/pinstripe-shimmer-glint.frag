// =============================================================================
//   pinstripe-shimmer-glint — shimmer sweep over vertical stripes (animated)
//   Stripes & Lines family, animated batch basic-142 (pgen#2938)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended — DO NOT redeclare. `transform` provides patternFragCoord();
//   `palette` provides paletteRGB() and PALETTE_SIZE.
//
//   Standard uniforms: u_resolution, u_seed, u_palette[24], v_uv, outColor,
//     u_modActive. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_glintPhase.
//
//   CPU/GPU PARITY: u_modActive == 0.0 mirrors CPU generate(): same stripe
//   bucket, same diagonal glint axis, same exp() lobe, same toward-white brighten.
//   NOTE: paletteRGB() is 0..1; the toward-white target is vec3(1.0) here, which
//   matches the CPU's 0..255 brighten toward 255 after normalization.
//
//   Uniform list MUST match buildUniforms() in pinstripe-shimmer-glint.ts 1:1.

uniform float u_stripeCount;     // vertical stripe count = stripeCount * granularity
uniform float u_glintWidth;      // shimmer band width
uniform float u_glintIntensity;  // shimmer brightness boost
uniform float u_glintTilt;       // diagonal tilt of the shimmer band
uniform float u_glintPhase;      // host-resolved shimmer position, neutral = 0

void main() {
  vec2 fragCoord = patternFragCoord();
  float u = fragCoord.x / u_resolution.x;
  // v: 0 at top, 1 at bottom (flip GL bottom-left origin to match CPU).
  float v = 1.0 - (fragCoord.y / u_resolution.y);

  // Base stripe bucket.
  float stripeCoord = u * u_stripeCount;
  float bucketF = floor(stripeCoord);
  int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
  vec3 base = paletteRGB(bucket);

  float invW2 = 1.0 / (u_glintWidth * u_glintWidth);

  // Diagonal shimmer band centre slides with glintPhase (wrap [0,1)).
  float axis = u + v * u_glintTilt;
  float center = fract(0.5 + u_glintPhase);
  float d = axis - center;
  float glint = exp(-d * d * invW2) * u_glintIntensity;

  // Brighten toward white in the glint band.
  vec3 rgb = min(base + (vec3(1.0) - base) * glint, vec3(1.0));

  if (u_modActive == 0.0) {
    // Static branch — identical glint (already smooth), matches CPU generate().
    outColor = vec4(rgb, 1.0);
  } else {
    outColor = vec4(rgb, 1.0);
  }
}
