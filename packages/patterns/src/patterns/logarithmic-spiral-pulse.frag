// =============================================================================
//   logarithmic-spiral-pulse — equiangular logarithmic-spiral arms (animated)
//   Curves & Spirographs, batch basic-164 (epic pgen#2957, sub pgen#2975)
// =============================================================================
//
//   User-source half. Loader prepends standard lib chunks — DO NOT redeclare.
//   NO TIME MATH — motion comes from host-resolved u_pulsePhase. u_timeSec is
//   available but MUST NOT be used for motion.
//   CPU/GPU PARITY: u_modActive == 0.0 byte-matches CPU generate().

uniform float u_pulsePhase;
uniform float u_arms;
uniform float u_tightness; // tightness * granularity, folded host-side

const float LSP_TWO_PI = 6.28318530717958647692;
const float LSP_RADIUS_FLOOR = 0.0025;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float rm = max(sqrt(p.x * p.x + p.y * p.y), LSP_RADIUS_FLOOR);
  float angle = atan(p.y, p.x);

  // Logarithmic-spiral coordinate; pulsePhase scrolls it outward.
  float spiral = log(rm) * u_tightness - u_arms * (angle / LSP_TWO_PI) + u_pulsePhase;
  float bucketF = floor(spiral);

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(spiral));
  }

  outColor = vec4(rgb, 1.0);
}
