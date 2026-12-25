// =============================================================================
//   prism-tint-glow — a breathing prismatic tint glow (animated)
//   Foundations family, animated batch basic-141 (pgen#2936)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended — DO NOT redeclare. `transform` provides patternFragCoord();
//   `palette` provides paletteRGB() and PALETTE_SIZE.
//
//   Standard uniforms: u_resolution, u_seed, u_palette[24], v_uv, outColor,
//     u_modActive. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_breathePhase.
//
//   CPU/GPU PARITY: u_modActive == 0.0 mirrors CPU generate(): same half-diagonal
//   radial coordinate, same breathing radius (cos) + tint shift (sin), same
//   pow() falloff. Both branches identical (the glow is already smooth).
//
//   Uniform list MUST match buildUniforms() in prism-tint-glow.ts 1:1.

uniform float u_glowRadius;    // base glow radius (of half-diagonal), / granularity
uniform float u_breathAmount;  // radius breathe amplitude
uniform float u_softness;      // falloff exponent
uniform float u_breathePhase;  // host-resolved breathe phase, neutral = 0

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 c = u_resolution * 0.5;
  float halfDiag = length(c);
  vec2 d = (fragCoord - c) / halfDiag;
  float r = length(d);

  // Radius breathes (cos), tint shifts (sin) — both seamless over the loop.
  float radius = u_glowRadius * (1.0 + cos(u_breathePhase) * u_breathAmount);
  float tintMix = 0.5 + 0.5 * sin(u_breathePhase);

  vec3 bg = paletteRGB(0);
  vec3 tint = mix(paletteRGB(4), paletteRGB(6), tintMix);

  float fall = max(0.0, 1.0 - r / radius);
  float glow = pow(fall, u_softness);

  vec3 rgb = mix(bg, tint, glow);

  if (u_modActive == 0.0) {
    // Static branch — mirrors CPU generate() exactly.
    outColor = vec4(rgb, 1.0);
  } else {
    outColor = vec4(rgb, 1.0);
  }
}
