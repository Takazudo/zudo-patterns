// =============================================================================
//   deco-fan-sweep — Art-Deco radial fan with a rotating sweep (animated)
//   Art Movements & Retro family, batch basic-190 (epic pgen#2960)
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. patternFragCoord()
//   gives pixel-space coordinates after the pattern-param transform.
//
//   NO TIME MATH — motion comes from host-resolved u_sweepPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output byte-matches CPU
//   generate(): same polar mapping, same floor() wedge/ring buckets, same hard
//   3-level sweep darkening.

uniform float u_wedges;      // angular wedge count
uniform float u_rings;       // radial ring count (rings * granularity)
uniform float u_sweepPhase;  // host-resolved sweep rotation (radians)

const float DF_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float radius = length(p);
  float angle = atan(p.y, p.x);
  float ang01 = angle / DF_TWO_PI + 0.5;

  float wedge = floor(ang01 * u_wedges);
  float ring = floor(radius * u_rings);

  float bucketRaw = wedge + ring;
  int bucket = int(mod(mod(bucketRaw, float(PALETTE_SIZE)) + float(PALETTE_SIZE), float(PALETTE_SIZE)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  float sweepPos = ang01 * DF_TWO_PI - u_sweepPhase;
  float sweepRaw = 0.5 + 0.5 * cos(sweepPos);

  vec3 base = paletteRGB(bucket);

  // §u_modActive gate: static branch hard-buckets the sweep into 3 levels
  // (byte-matches CPU). Modulated branch may use the smooth sweep for a softer
  // searchlight.
  vec3 rgb;
  if (u_modActive == 0.0) {
    float level = min(2.0, floor(sweepRaw * 3.0));
    float dark = 0.45 + 0.275 * level;
    rgb = base * dark;
  } else {
    float dark = 0.45 + 0.55 * sweepRaw;
    rgb = base * dark;
  }

  outColor = vec4(rgb, 1.0);
}
