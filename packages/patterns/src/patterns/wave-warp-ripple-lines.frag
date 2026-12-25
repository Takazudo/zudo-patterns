// =============================================================================
//   wave-warp-ripple-lines — wave-displaced vertical stripes (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_wavePhase.
//
//   CPU/GPU PARITY: u_modActive == 0.0 mirrors CPU generate(): same sine
//   displacement, same floor() bucketing, same hard palette pick.
//
//   Uniform list MUST match buildUniforms() in wave-warp-ripple-lines.ts 1:1.

uniform float u_stripeCount;  // vertical stripe count = stripeCount * granularity
uniform float u_amplitude;    // displacement amplitude in stripe units
uniform float u_waveCycles;   // vertical wave cycles down the canvas
uniform float u_wavePhase;    // host-resolved wave phase (turns), neutral = 0

const float WWRL_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float u = fragCoord.x / u_resolution.x;
  // v: 0 at top, 1 at bottom (flip GL bottom-left origin to match CPU).
  float v = 1.0 - (fragCoord.y / u_resolution.y);

  // Sine displacement (in stripe units) travelling down the canvas.
  float disp = u_amplitude * sin((v * u_waveCycles + u_wavePhase) * WWRL_TWO_PI);
  float stripeCoord = u * u_stripeCount + disp;
  float bucketF = floor(stripeCoord);

  int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard stripe pick, must match CPU generate() exactly.
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — soft blend between adjacent stripes for a smoother ripple.
    int next = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    next = clamp(next, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(bucket), paletteRGB(next), fract(stripeCoord));
  }

  outColor = vec4(rgb, 1.0);
}
