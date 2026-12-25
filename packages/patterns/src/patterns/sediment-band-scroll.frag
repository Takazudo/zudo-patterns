// =============================================================================
//   sediment-band-scroll — stratified sediment layers scrolling (animated)
//   Maps & Terrain family, batch basic-194 (epic pgen#2960)
// =============================================================================
//
//   User-source half. Lib chunks (precision, uniforms, transform, hash,
//   noise2d, fbm, palette, helpers2) are prepended — DO NOT redeclare.
//
//   NO TIME MATH — motion comes from host-resolved u_scrollPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel — same tilt undulation, same hard floor()
//   strata bucketing, no mix() in the static branch.

uniform float u_strataBands;  // strataBands * granularity
uniform float u_scrollPhase;  // host-resolved scroll offset (neutral 0)
uniform float u_tiltAmp;      // tilt amplitude
uniform float u_tiltFreq;     // tilt frequency

const float SBS_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  // Tilt undulates the layer boundaries; scrollPhase scrolls vertically.
  float tilt = u_tiltAmp * sin(p.x * u_tiltFreq * SBS_TWO_PI);
  float strata = (p.y + tilt + u_scrollPhase) * u_strataBands;

  float bandF = floor(strata);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bandF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent strata bands.
    int i0 = int(mod(bandF, float(PALETTE_SIZE)));
    int i1 = int(mod(bandF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(strata));
  }

  outColor = vec4(rgb, 1.0);
}
