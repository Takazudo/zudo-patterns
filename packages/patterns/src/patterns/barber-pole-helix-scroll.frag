// =============================================================================
//   barber-pole-helix-scroll — climbing helix of diagonal bands (animated)
//   Stripes & Lines family, animated batch basic-142 (pgen#2938)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) are
//   prepended — DO NOT redeclare. `transform` provides patternFragCoord();
//   `palette` provides paletteRGB() and PALETTE_SIZE.
//
//   Standard uniforms: u_resolution, u_seed, u_palette[24], v_uv, outColor,
//     u_modActive. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_scrollPhase.
//
//   CPU/GPU PARITY: u_modActive == 0.0 mirrors CPU generate(): same sheared band
//   coordinate, same floor() bucketing, same hard palette pick.
//
//   Uniform list MUST match buildUniforms() in barber-pole-helix-scroll.ts 1:1.

uniform float u_bandCount;    // diagonal band count = bandCount * granularity
uniform float u_tilt;         // diagonal shear (horizontal shift per unit height)
uniform float u_scrollPhase;  // host-resolved band scroll, neutral = 0

void main() {
  vec2 fragCoord = patternFragCoord();
  float u = fragCoord.x / u_resolution.x;
  // v: 0 at top, 1 at bottom (flip GL bottom-left origin to match CPU).
  float v = 1.0 - (fragCoord.y / u_resolution.y);

  // Sheared diagonal band coordinate; scrolls by scrollPhase.
  float band = (u + v * u_tilt) * u_bandCount + u_scrollPhase;
  float bucketF = floor(band);

  int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard band pick, must match CPU generate() exactly.
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — soft blend between adjacent bands for a smoother climb.
    int next = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    next = clamp(next, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(bucket), paletteRGB(next), fract(band));
  }

  outColor = vec4(rgb, 1.0);
}
