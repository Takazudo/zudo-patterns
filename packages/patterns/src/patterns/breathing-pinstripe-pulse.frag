// =============================================================================
//   breathing-pinstripe-pulse — pulsing-width pinstripes (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_breathPhase.
//
//   CPU/GPU PARITY: u_modActive == 0.0 mirrors CPU generate(): same breathing
//   duty, same centred ink test, same per-period fg colour, same hard pick.
//
//   Uniform list MUST match buildUniforms() in breathing-pinstripe-pulse.ts 1:1.

uniform float u_stripePeriods;  // pinstripe periods = stripePeriods * granularity
uniform float u_baseWidth;      // baseline ink width fraction of a period
uniform float u_breathAmount;   // ink-width swing amplitude
uniform float u_breathPhase;    // host-resolved breath phase (turns), neutral = 0

const float BPP_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float u = fragCoord.x / u_resolution.x;

  // Breathing duty: baseWidth ± breathAmount, clamped to (0,1).
  float duty = clamp(u_baseWidth + u_breathAmount * cos(u_breathPhase * BPP_TWO_PI), 0.02, 0.95);

  float stripeCoord = u * u_stripePeriods;
  float within = stripeCoord - floor(stripeCoord);
  bool onInk = abs(within - 0.5) < duty * 0.5;

  int fgIdx = int(mod(floor(stripeCoord), float(PALETTE_SIZE - 1))) + 1;
  fgIdx = clamp(fgIdx, 1, PALETTE_SIZE - 1);

  vec3 bg = paletteRGB(0);
  vec3 fg = paletteRGB(fgIdx);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard ink/gap pick, must match CPU generate() exactly.
    rgb = onInk ? fg : bg;
  } else {
    // Animated branch — anti-aliased ink edges for a smoother breath.
    float edge = duty * 0.5;
    float d = abs(within - 0.5);
    float mask = smoothstep(edge, edge - 0.02, d);
    rgb = mix(bg, fg, mask);
  }

  outColor = vec4(rgb, 1.0);
}
