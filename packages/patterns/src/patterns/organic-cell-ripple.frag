// =============================================================================
//   organic-cell-ripple — filled cells rippling outward from their centres
//   Cells, Voronoi & Packing animated batch (basic-166, epic pgen#2957)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare. transform →
//   patternFragCoord(); helpers2 → voronoiF1F2().
//
//   NO TIME MATH. Motion from host-resolved u_ripplePhase. u_modActive == 0.0
//   gates the static byte-match branch.
//
//   VISUAL: each Worley cell is flood-filled with a bright palette color chosen
//   by its hash, and a concentric ripple runs outward from the feature point —
//   brightness is a sine of the F1 distance times u_rippleScale, scrolled by
//   u_ripplePhase and offset by the per-cell hash. Dark base, bright cells.

uniform float u_cellScale;       // cells across shorter axis (granularity folded)
uniform float u_baseCellScale;   // pre-granularity scale, for center anchor
uniform float u_rippleScale;     // radial frequency of the ripple in each cell
uniform float u_ripplePhase;     // host-resolved ripple phase, radians (no time math)

const float OCR_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / minDim;

  vec2 c = (0.5 * u_resolution) / minDim;
  vec2 wp = (uv - c) * u_cellScale + c * u_baseCellScale;

  vec3 w = voronoiF1F2(wp);
  float f1 = w.x;
  float cellHash = w.z;

  float rippleArg = u_ripplePhase + f1 * u_rippleScale * OCR_TWO_PI
    + cellHash * OCR_TWO_PI;
  float ripple = 0.5 + 0.5 * sin(rippleArg);

  int brightIdx = int(cellHash * 7.0) + 1;
  brightIdx = clamp(brightIdx, 1, PALETTE_SIZE - 1);
  vec3 base = paletteRGB(0);
  vec3 bright = paletteRGB(brightIdx);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard two-level ripple, must match CPU generate().
    float litLevel = (ripple < 0.5) ? 0.4 : 1.0;
    rgb = mix(base, bright, litLevel);
  } else {
    // Animated branch — smooth concentric ripple breathing over time.
    rgb = mix(base, bright, ripple);
  }

  outColor = vec4(rgb, 1.0);
}
