// =============================================================================
//   harmonograph-damped-sway — damped harmonograph interference (animated)
//   Curves & Spirographs, batch basic-164 (epic pgen#2957, sub pgen#2975)
// =============================================================================
//
//   User-source half. Loader prepends standard lib chunks — DO NOT redeclare.
//   NO TIME MATH — motion comes from host-resolved u_swayPhase. u_timeSec is
//   available but MUST NOT be used for motion.
//   CPU/GPU PARITY: u_modActive == 0.0 byte-matches CPU generate().

uniform float u_swayPhase;
uniform float u_freqX;
uniform float u_freqY;
uniform float u_decay;
uniform float u_bandScale;

const float HD_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float rm = sqrt(p.x * p.x + p.y * p.y);
  float damp = exp(-u_decay * rm);
  float sx = sin(u_freqX * p.x * HD_TWO_PI);
  float sy = sin(u_freqY * p.y * HD_TWO_PI + u_swayPhase);
  float field = damp * (sx + sy);
  float band = field * u_bandScale;
  float bucketF = floor(band);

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
  }

  outColor = vec4(rgb, 1.0);
}
