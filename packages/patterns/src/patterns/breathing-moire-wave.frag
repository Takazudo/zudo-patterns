// =============================================================================
//   breathing-moire-wave — breathing moiré interference (animated)
//   Optical Illusions family, batch basic-172 (epic pgen#2958, sub pgen#2984)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Lib chunks are prepended
//   by the loader — DO NOT redeclare. patternFragCoord() = pixel-space.
//
//   NO TIME MATH — motion comes from host-resolved u_breathePhase. Neutral = 0
//   → static output matching CPU generate(). When u_modActive == 0.0 the GPU
//   output must match CPU generate() pixel-for-pixel.

uniform float u_breathePhase;  // already-modulated fringe shift (turns)
uniform float u_frequency;     // frequency * granularity (ring frequency)
uniform float u_beat;          // beat offset between the two ring fields

const float BM_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float rm = length(p);

  float w1 = sin(rm * u_frequency * BM_TWO_PI);
  float w2 = sin(rm * u_frequency * (1.0 + u_beat) * BM_TWO_PI + u_breathePhase * BM_TWO_PI);
  float moire = (w1 * w2 * 0.5 + 0.5) * float(PALETTE_SIZE);
  float bucketF = floor(moire);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent fringe bands.
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(moire));
  }

  outColor = vec4(rgb, 1.0);
}
