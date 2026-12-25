// =============================================================================
//   enigma-rotation — Enigma phantom-rotation illusion (animated)
//   Optical Illusions family, batch basic-172 (epic pgen#2958, sub pgen#2984)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Lib chunks are prepended
//   by the loader — DO NOT redeclare. patternFragCoord() = pixel-space.
//
//   NO TIME MATH — motion comes from host-resolved u_rotPhase. Neutral = 0 →
//   static output matching CPU generate(). When u_modActive == 0.0 the GPU
//   output must match CPU generate() pixel-for-pixel.

uniform float u_rotPhase;  // already-modulated spoke drift (turns)
uniform float u_spokes;    // fine radial spoke count
uniform float u_zones;     // zones * granularity (concentric ring-zone scale)

const float EN_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float rm = length(p);
  float angle = atan(p.y, p.x);

  float zoneF = rm * u_zones;
  float zoneIdx = floor(zoneF);
  // Alternate zones counter-rotate (phantom-rotation driver).
  float dir = mod(zoneIdx, 2.0) < 1.0 ? 1.0 : -1.0;
  float ang01 = angle / EN_TWO_PI + 0.5 + u_rotPhase * dir;

  float spokeIdx = floor(ang01 * u_spokes);
  float bucketF = spokeIdx + zoneIdx;

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent spokes.
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(ang01 * u_spokes));
  }

  outColor = vec4(rgb, 1.0);
}
