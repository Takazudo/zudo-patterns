// =============================================================================
//   accordion-pleat-breathe — breathing accordion pleat spacing (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_pleatPhase.
//
//   CPU/GPU PARITY: u_modActive == 0.0 mirrors CPU generate(): same sine warp on
//   u, same floor() bucketing, same hard palette pick. Bands are vertical so the
//   colour depends only on x (no y-flip needed for the band coordinate).
//
//   Uniform list MUST match buildUniforms() in accordion-pleat-breathe.ts 1:1.

uniform float u_pleatCount;     // pleat band count = pleatCount * granularity
uniform float u_warpStrength;   // accordion warp strength
uniform float u_pleatPhase;     // host-resolved warp phase (turns), neutral = 0

const float APB_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float u = fragCoord.x / u_resolution.x;

  // Accordion warp: add a sine bump to u so spacing bunches/spreads.
  float warp = u_warpStrength * sin((u + u_pleatPhase) * APB_TWO_PI);
  float warped = u + warp;
  float band = warped * u_pleatCount;
  float bucketF = floor(band);

  int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard band pick, must match CPU generate() exactly.
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — soft blend between adjacent pleats for a smoother fold.
    int next = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    next = clamp(next, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(bucket), paletteRGB(next), fract(band));
  }

  outColor = vec4(rgb, 1.0);
}
