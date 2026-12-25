// =============================================================================
//   hue-cycle-wash — cycling diagonal palette wash (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_cyclePhase.
//
//   CPU/GPU PARITY: u_modActive == 0.0 mirrors CPU generate(): same projected
//   gradient coordinate, same floor() bucketing, same linear palette blend. The
//   CPU path ALWAYS blends adjacent palette entries, so the static branch blends
//   too (both branches identical here).
//
//   Uniform list MUST match buildUniforms() in hue-cycle-wash.ts 1:1.

uniform float u_angle;       // gradient angle in turns
uniform float u_sweeps;      // palette sweeps = sweeps * granularity
uniform float u_cyclePhase;  // host-resolved palette offset, neutral = 0

void main() {
  vec2 fragCoord = patternFragCoord();
  float nx = fragCoord.x / u_resolution.x;
  // Flip GL bottom-left origin so ny matches CPU top-down normalization.
  float ny = 1.0 - (fragCoord.y / u_resolution.y);

  float theta = u_angle * 6.28318530717958647692;
  vec2 axis = vec2(cos(theta), sin(theta));

  float g = (nx * axis.x + ny * axis.y) * 0.5 + 0.5;
  float palCoord = g * u_sweeps * float(PALETTE_SIZE) + u_cyclePhase;
  float bucketF = floor(palCoord);
  float within = palCoord - bucketF;

  int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
  int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
  i0 = clamp(i0, 0, PALETTE_SIZE - 1);
  i1 = clamp(i1, 0, PALETTE_SIZE - 1);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — linear palette blend, mirrors CPU generate() exactly.
    rgb = mix(paletteRGB(i0), paletteRGB(i1), within);
  } else {
    // Animated branch — identical blend (the wash is already smooth).
    rgb = mix(paletteRGB(i0), paletteRGB(i1), within);
  }

  outColor = vec4(rgb, 1.0);
}
