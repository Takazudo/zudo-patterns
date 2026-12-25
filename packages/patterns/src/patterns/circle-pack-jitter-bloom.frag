// =============================================================================
//   circle-pack-jitter-bloom — packed discs that bloom and shrink per cell
//   Cells, Voronoi & Packing animated batch (basic-166, epic pgen#2957)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare. transform →
//   patternFragCoord(); helpers2 → voronoiF1F2().
//
//   NO TIME MATH. Motion from host-resolved u_jitterPhase. u_modActive == 0.0
//   gates the static byte-match branch.
//
//   VISUAL: a disc is packed around each Worley feature point (drawn where the
//   F1 distance is below a per-cell radius). The disc radius blooms and shrinks
//   per cell with u_jitterPhase + a per-cell hash, so the packing jostles like
//   bubbles inflating and deflating. Dark base, bright palette discs.

uniform float u_cellScale;       // cells across shorter axis (granularity folded)
uniform float u_baseCellScale;   // pre-granularity scale, for center anchor
uniform float u_radius;          // base disc radius (in cell units, ~0..0.7)
uniform float u_bloom;           // bloom amplitude added/removed from radius
uniform float u_jitterPhase;     // host-resolved jitter phase, radians (no time math)

const float CPJB_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / minDim;

  vec2 c = (0.5 * u_resolution) / minDim;
  vec2 wp = (uv - c) * u_cellScale + c * u_baseCellScale;

  vec3 w = voronoiF1F2(wp);
  float f1 = w.x;
  float cellHash = w.z;

  // Per-cell bloomed radius.
  float bloomArg = u_jitterPhase + cellHash * CPJB_TWO_PI;
  float bloom = sin(bloomArg);                 // [-1,1]
  float radius = u_radius + u_bloom * bloom;   // bloomed disc radius

  int brightIdx = int(cellHash * 7.0) + 1;
  brightIdx = clamp(brightIdx, 1, PALETTE_SIZE - 1);
  vec3 base = paletteRGB(0);
  vec3 bright = paletteRGB(brightIdx);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard disc mask, must match CPU generate().
    float inDisc = (f1 < radius) ? 1.0 : 0.0;
    rgb = mix(base, bright, inDisc);
  } else {
    // Animated branch — soft anti-aliased disc edge for a bubbly bloom.
    float inDisc = 1.0 - smoothstep(radius - 0.06, radius, f1);
    rgb = mix(base, bright, inDisc);
  }

  outColor = vec4(rgb, 1.0);
}
