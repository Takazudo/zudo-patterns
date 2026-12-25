// =============================================================================
//   foam-bubble-shimmer — soap-foam bubble rims that shimmer in turn
//   Cells, Voronoi & Packing animated batch (basic-166, epic pgen#2957)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare. transform →
//   patternFragCoord(); helpers2 → voronoiF1F2().
//
//   NO TIME MATH. Motion from host-resolved u_shimmerPhase. u_modActive == 0.0
//   gates the static byte-match branch.
//
//   VISUAL: each cell is a bubble drawn as a bright ring (rim) at a fixed F1
//   radius, leaving the interior dark — like soap foam. Each bubble's rim
//   brightness shimmers per-cell with u_shimmerPhase + a per-cell hash, so
//   highlights chase across the foam. Dark base, bright palette rims.

uniform float u_cellScale;       // cells across shorter axis (granularity folded)
uniform float u_baseCellScale;   // pre-granularity scale, for center anchor
uniform float u_rimRadius;       // F1 radius at which the bubble rim sits
uniform float u_rimWidth;        // half-thickness of the rim band
uniform float u_shimmerPhase;    // host-resolved shimmer phase, radians (no time math)

const float FBS_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / minDim;

  vec2 c = (0.5 * u_resolution) / minDim;
  vec2 wp = (uv - c) * u_cellScale + c * u_baseCellScale;

  vec3 w = voronoiF1F2(wp);
  float f1 = w.x;
  float cellHash = w.z;

  // Distance of this pixel's F1 from the rim radius — small on the rim.
  float rimDist = abs(f1 - u_rimRadius);
  float onRim = (rimDist < u_rimWidth) ? 1.0 : 0.0;

  float shimmerArg = u_shimmerPhase + cellHash * FBS_TWO_PI;
  float shimmer = 0.5 + 0.5 * sin(shimmerArg);

  int brightIdx = int(cellHash * 7.0) + 1;
  brightIdx = clamp(brightIdx, 1, PALETTE_SIZE - 1);
  vec3 base = paletteRGB(0);
  vec3 bright = paletteRGB(brightIdx);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard rim mask, must match CPU generate().
    float litLevel = (onRim > 0.5) ? shimmer : 0.0;
    rgb = mix(base, bright, litLevel);
  } else {
    // Animated branch — soft rim falloff that shimmers over time.
    float soft = 1.0 - smoothstep(0.0, u_rimWidth, rimDist);
    float litLevel = soft * shimmer;
    rgb = mix(base, bright, litLevel);
  }

  outColor = vec4(rgb, 1.0);
}
