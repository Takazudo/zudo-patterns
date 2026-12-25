// =============================================================================
//   liquid-chrome-ripple — rippling liquid-metal sheet (animated)
//   GLSL Animated Patterns — batch basic-176 (glow-liquid-cosmic, epic pgen#2958)
// =============================================================================
//
//   Concentric + interference sine-sum field through a triangle-wave remap so
//   the palette bands read as chrome reflections rippling outward, advected by
//   the modulatable `ripplePhase`. NO time math — motion comes from
//   u_ripplePhase.
//
//   The loader prepends the standard lib chunks; do NOT redeclare them.
//   CPU/GPU PARITY: u_modActive == 0.0 uses hard floor() bucketing to byte-match
//   the CPU generate(); the modulated branch interpolates.

uniform float u_freq;          // base frequency = BASE_FREQ * granularity
uniform float u_contrast;      // chrome band sharpness
uniform float u_interference;  // secondary-source weight
uniform float u_ripplePhase;   // already-modulated motion phase (neutral = 0)

const float LCR_TWO_PI = 6.28318530717958647692;

// Triangle wave on [0,1] → [0,1].
float tri(float x) {
  return abs(fract(x) - 0.5) * 2.0;
}

float chromeField(vec2 n, float freq, float contrast, float interference, float phase) {
  float r1 = length(n);
  vec2 d = n - vec2(0.35, -0.25);
  float r2 = length(d);
  float v = sin(r1 * freq - phase);
  v += sin(r2 * freq * 1.2 - phase * 0.8) * interference;
  float nn = (v + 1.0 + interference) / (2.0 + 2.0 * interference);
  return tri(nn * contrast);
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 n = (fragCoord - u_resolution * 0.5) / shortEdge;

  float field = chromeField(n, u_freq, u_contrast, u_interference, u_ripplePhase);
  float cycled = field + u_ripplePhase / LCR_TWO_PI;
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
