// =============================================================================
//   comet-shower-trails — diagonal comet streaks (animated)
//   GLSL Animated Patterns — batch basic-176 (glow-liquid-cosmic, epic pgen#2958)
// =============================================================================
//
//   Sheared sine-sum field with a strong directional bias forming long diagonal
//   comet streaks, advected along the travel axis by the modulatable
//   `streakPhase`. NO time math — motion comes from u_streakPhase.
//
//   The loader prepends the standard lib chunks; do NOT redeclare them.
//   CPU/GPU PARITY: u_modActive == 0.0 uses hard floor() bucketing to byte-match
//   the CPU generate(); the modulated branch interpolates for smoother motion.

uniform float u_freq;         // base frequency = BASE_FREQ * granularity
uniform float u_elongation;   // streak elongation along the axis
uniform float u_angle;        // streak travel direction (radians)
uniform float u_streakPhase;  // already-modulated motion phase (neutral = 0)

const float CST_TWO_PI = 6.28318530717958647692;

float streakField(vec2 n, float freq, float elong, float ca, float sa, float phase) {
  float u = n.x * ca - n.y * sa;
  float w = n.x * sa + n.y * ca;
  float v = 0.0;
  v += sin(u * (freq / elong) + phase * 2.0);
  v += sin(w * freq * 1.5);
  v += sin(w * freq * 0.5 + u * 0.3 - phase);
  return (v + 3.0) / 6.0;
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 n = (fragCoord - u_resolution * 0.5) / shortEdge;

  float ca = cos(u_angle);
  float sa = sin(u_angle);
  float field = streakField(n, u_freq, u_elongation, ca, sa, u_streakPhase);
  float cycled = field + u_streakPhase / CST_TWO_PI;
  float bucketF = floor(cycled * float(PALETTE_SIZE));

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(cycled * float(PALETTE_SIZE)));
  }

  outColor = vec4(rgb, 1.0);
}
