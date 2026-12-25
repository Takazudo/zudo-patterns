// =============================================================================
//   contour-morph-drift — drifting topographic contour bands (animated)
//   Maps & Terrain family, batch basic-194 (epic pgen#2960)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The loader prepends the
//   standard lib chunks (precision, uniforms, transform, hash, noise2d, fbm,
//   palette, helpers2) — DO NOT redeclare them.
//
//   NO TIME MATH — motion comes from host-resolved u_contourPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel — same elevation field, same hard floor()
//   band bucketing, no mix() in the static branch.

uniform float u_ridgeFreq;     // ridgeFreq * granularity
uniform float u_contourPhase;  // host-resolved drift offset (neutral 0)
uniform float u_contourBands;  // number of contour bands
uniform float u_warpAmount;    // cross-ridge warp strength

const float CMD_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  // Elevation field: two crossed sine ridges + a diagonal warp term.
  float warp = u_warpAmount * sin((p.x + p.y) * u_ridgeFreq * CMD_TWO_PI);
  float elev =
      sin(p.x * u_ridgeFreq * CMD_TWO_PI + warp) +
      sin(p.y * u_ridgeFreq * CMD_TWO_PI - warp);

  float e01 = elev * 0.25 + 0.5 + u_contourPhase;
  float bandF = floor(e01 * u_contourBands);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bandF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent contour bands.
    int i0 = int(mod(bandF, float(PALETTE_SIZE)));
    int i1 = int(mod(bandF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(e01 * u_contourBands));
  }

  outColor = vec4(rgb, 1.0);
}
