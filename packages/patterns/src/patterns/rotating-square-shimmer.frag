// =============================================================================
//   rotating-square-shimmer — rotating-square nest illusion (animated)
//   Optical Illusions family, batch basic-172 (epic pgen#2958, sub pgen#2984)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Lib chunks are prepended
//   by the loader — DO NOT redeclare. patternFragCoord() = pixel-space.
//
//   NO TIME MATH — motion comes from host-resolved u_shimmerPhase. Neutral = 0
//   → static output matching CPU generate(). When u_modActive == 0.0 the GPU
//   output must match CPU generate() pixel-for-pixel.

uniform float u_shimmerPhase;  // already-modulated global rotation (turns)
uniform float u_squares;       // squares * granularity (box-ring scale)
uniform float u_twist;         // rotation growth rate with radius

const float RS_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float baseRot = u_shimmerPhase * RS_TWO_PI;
  float rm = max(abs(p.x), abs(p.y));
  float rot = baseRot + rm * u_twist * RS_TWO_PI;
  float cs = cos(rot);
  float sn = sin(rot);
  vec2 r = vec2(p.x * cs - p.y * sn, p.x * sn + p.y * cs);

  float box = max(abs(r.x), abs(r.y));
  float bucketF = floor(box * u_squares);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent square rings.
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(box * u_squares));
  }

  outColor = vec4(rgb, 1.0);
}
