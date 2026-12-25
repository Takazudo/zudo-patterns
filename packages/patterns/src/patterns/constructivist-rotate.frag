// =============================================================================
//   constructivist-rotate — rotating angular sectors + radial bands (animated)
//   Art Movements & Retro family, batch basic-190 (epic pgen#2960)
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. patternFragCoord()
//   gives pixel-space coordinates after the pattern-param transform.
//
//   NO TIME MATH — motion comes from host-resolved u_rotPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output byte-matches CPU
//   generate(): same polar mapping, same rotation offset, same floor()
//   sector/band indices, same cross-mixed color bucket.

uniform float u_sectors;   // angular sector count (sectors * granularity)
uniform float u_bands;     // radial band count
uniform float u_rotPhase;  // host-resolved rotation (radians)

const float CR_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float radius = length(p);
  float angle = atan(p.y, p.x);
  float ang01 = (angle - u_rotPhase) / CR_TWO_PI + 0.5;

  float sector = floor(ang01 * u_sectors);
  float band = floor(radius * u_bands);

  float bucketRaw = sector * 3.0 + band * 2.0;
  int bucket = int(mod(mod(bucketRaw, float(PALETTE_SIZE)) + float(PALETTE_SIZE), float(PALETTE_SIZE)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  // §u_modActive gate: hard floor() bucket on both branches (crisp bold cells);
  // static branch byte-matches CPU generate().
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(bucket);
  } else {
    rgb = paletteRGB(bucket);
  }

  outColor = vec4(rgb, 1.0);
}
