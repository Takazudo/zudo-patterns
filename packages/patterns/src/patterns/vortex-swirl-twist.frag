// =============================================================================
//   vortex-swirl-twist — twisting vortex spiral illusion (animated)
//   Optical Illusions family, batch basic-172 (epic pgen#2958, sub pgen#2984)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Lib chunks are prepended
//   by the loader — DO NOT redeclare. patternFragCoord() = pixel-space.
//
//   NO TIME MATH — motion comes from host-resolved u_twistPhase. Neutral = 0 →
//   static output matching CPU generate(). When u_modActive == 0.0 the GPU
//   output must match CPU generate() pixel-for-pixel (same atan/log mapping,
//   same hard floor() bucketing).

uniform float u_twistPhase;     // already-modulated swirl rotation (turns)
uniform float u_twistStrength;  // twistStrength * granularity (radius twist rate)
uniform float u_arms;           // spiral arm count

const float VS_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float rm = length(p);
  float angle = atan(p.y, p.x);

  // Twist the angle by log(radius): straight arms curl into a spiral.
  float swirl = angle + u_twistStrength * log(rm + 1.0);
  float band = (swirl / VS_TWO_PI + u_twistPhase) * u_arms;
  float bucketF = floor(band);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent arms.
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
  }

  outColor = vec4(rgb, 1.0);
}
