// =============================================================================
//   edge-light-sweep — a sweeping warm light leak (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_sweepPhase.
//
//   CPU/GPU PARITY: u_modActive == 0.0 mirrors CPU generate(): same projected
//   axis coordinate, same base gradient, same two exp() leak lobes. Both branches
//   are identical here (the leak is already smooth).
//
//   Uniform list MUST match buildUniforms() in edge-light-sweep.ts 1:1.

uniform float u_angle;          // sweep angle in turns
uniform float u_leakWidth;      // leak band width = leakWidth / granularity
uniform float u_leakIntensity;  // leak intensity over the base gradient
uniform float u_sweepPhase;     // host-resolved sweep position, neutral = 0

void main() {
  vec2 fragCoord = patternFragCoord();
  float nx = fragCoord.x / u_resolution.x;
  // Flip GL bottom-left origin so ny matches CPU top-down normalization.
  float ny = 1.0 - (fragCoord.y / u_resolution.y);

  float theta = u_angle * 6.28318530717958647692;
  vec2 axis = vec2(cos(theta), sin(theta));
  float t = (nx * axis.x + ny * axis.y) * 0.5 + 0.5;

  vec3 bg = paletteRGB(0);
  vec3 g1 = paletteRGB(2);
  vec3 leakA = paletteRGB(4);
  vec3 leakB = paletteRGB(5);

  // Base gradient bg→g1 along the leak axis.
  vec3 rgb = mix(bg, g1, t);

  float invW2 = 1.0 / (u_leakWidth * u_leakWidth);

  // Two leak lobes sliding with sweepPhase (wrap into [0,1)).
  float c1 = fract(0.4 + u_sweepPhase);
  float c2 = fract(0.7 + u_sweepPhase * 0.8);
  float d1 = t - c1;
  float d2 = t - c2;
  float leak1 = exp(-d1 * d1 * invW2) * u_leakIntensity;
  float leak2 = exp(-d2 * d2 * invW2) * u_leakIntensity * 0.7;

  rgb = min(rgb + leakA * leak1 + leakB * leak2, vec3(1.0));

  if (u_modActive == 0.0) {
    // Static branch — identical leak (no extra smoothing needed).
    outColor = vec4(rgb, 1.0);
  } else {
    outColor = vec4(rgb, 1.0);
  }
}
