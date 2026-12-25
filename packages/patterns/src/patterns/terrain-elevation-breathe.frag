// =============================================================================
//   terrain-elevation-breathe — stepped elevation terraces breathing (animated)
//   Maps & Terrain family, batch basic-194 (epic pgen#2960)
// =============================================================================
//
//   User-source half. Lib chunks are prepended — DO NOT redeclare.
//
//   NO TIME MATH — motion comes from host-resolved u_breathePhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel — same heightmap, same hard floor() terrace
//   bucketing, no mix() in the static branch.

uniform float u_hillFreq;      // hillFreq * granularity
uniform float u_breathePhase;  // host-resolved breathe offset (neutral 0)
uniform float u_terraceSteps;  // number of terrace steps
uniform float u_radialBias;    // radial elevation falloff

const float TEB_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float r = length(p);
  // Heightmap: crossed hills minus a radial falloff, breathing in/out.
  float hills = sin(p.x * u_hillFreq * TEB_TWO_PI) * sin(p.y * u_hillFreq * TEB_TWO_PI);
  float elev = (hills - r * u_radialBias + u_breathePhase) * 0.5 + 0.5;

  float bandF = floor(elev * u_terraceSteps);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bandF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent terrace levels.
    int i0 = int(mod(bandF, float(PALETTE_SIZE)));
    int i1 = int(mod(bandF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(elev * u_terraceSteps));
  }

  outColor = vec4(rgb, 1.0);
}
