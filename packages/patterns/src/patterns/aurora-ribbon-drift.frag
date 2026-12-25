// =============================================================================
//   aurora-ribbon-drift — a single drifting aurora ribbon (animated)
//   Foundations family, animated batch basic-141 (pgen#2936)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) are
//   prepended — DO NOT redeclare. `transform` provides patternFragCoord();
//   `fbm` provides fbm(); `palette` provides paletteRGB() and PALETTE_SIZE.
//
//   Standard uniforms: u_resolution, u_seed, u_palette[24], v_uv, outColor,
//     u_modActive. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_driftPhase.
//
//   CPU/GPU PARITY: u_modActive == 0.0 mirrors CPU generate(): same fbm-warped
//   centre-line, same glow falloff, same floor() ribbon-colour bucketing. fbm()
//   differs slightly across backends (documented DELTA) but the strategy is
//   identical and the static branch uses a hard floor() colour pick.
//
//   Uniform list MUST match buildUniforms() in aurora-ribbon-drift.ts 1:1.

uniform float u_thickness;    // ribbon vertical thickness
uniform float u_waviness;     // fbm warp of the centre-line
uniform float u_rippleScale;  // fbm freq along the ribbon = rippleScale * granularity
uniform float u_driftPhase;   // host-resolved sideways drift, neutral = 0

const int N_RIBBON = 4;
int ribbonIndex(int i) {
  // {5, 6, 3, 4}
  if (i == 0) return 5;
  if (i == 1) return 6;
  if (i == 2) return 3;
  return 4;
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float u = fragCoord.x / u_resolution.x;
  // Flip GL bottom-left origin so v matches CPU top-down normalization.
  float v = 1.0 - (fragCoord.y / u_resolution.y);

  float drift = sin(u_driftPhase) * 0.5;

  // fbm-warped ribbon centre-line, drifting sideways.
  float warp = fbm(vec2(u * u_rippleScale + drift, u_driftPhase * 0.15), 5.0) * u_waviness;
  float centre = 0.5 + warp;
  float dist = abs(v - centre);

  float glow = max(0.0, 1.0 - dist / u_thickness);
  float intensity = clamp(glow * glow, 0.0, 1.0);

  float bandCoord = u * u_rippleScale + drift;
  float bandRaw = floor(mod(bandCoord, float(N_RIBBON)));

  vec3 bg = paletteRGB(0);
  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard ribbon-colour pick, must match CPU generate().
    int bucket = int(mod(bandRaw, float(N_RIBBON)));
    bucket = clamp(bucket, 0, N_RIBBON - 1);
    rgb = mix(bg, paletteRGB(ribbonIndex(bucket)), intensity);
  } else {
    // Animated branch — blend across adjacent ribbon colours.
    int i0 = int(mod(bandRaw, float(N_RIBBON)));
    int i1 = int(mod(bandRaw + 1.0, float(N_RIBBON)));
    i0 = clamp(i0, 0, N_RIBBON - 1);
    i1 = clamp(i1, 0, N_RIBBON - 1);
    vec3 ribbon = mix(paletteRGB(ribbonIndex(i0)), paletteRGB(ribbonIndex(i1)), fract(bandCoord));
    rgb = mix(bg, ribbon, intensity);
  }

  outColor = vec4(rgb, 1.0);
}
