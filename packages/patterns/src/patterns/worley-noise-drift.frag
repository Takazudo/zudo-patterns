// =============================================================================
//   worley-noise-drift — Worley F1 field as drifting brightness terraces
//   Cells, Voronoi & Packing animated batch (basic-166, epic pgen#2957)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare. transform →
//   patternFragCoord(); helpers2 → voronoiF1F2().
//
//   NO TIME MATH. Motion from host-resolved u_driftPhase. u_modActive == 0.0
//   gates the static byte-match branch.
//
//   VISUAL: the F1 distance field is quantised into terraces (floor bands).
//   Each cell's terrace brightness drifts with u_driftPhase + a per-cell hash,
//   so the whole noise field slowly shifts between palette colors like drifting
//   clouds of cells. Dark base, bright palette terraces.

uniform float u_cellScale;       // cells across shorter axis (granularity folded)
uniform float u_baseCellScale;   // pre-granularity scale, for center anchor
uniform float u_terraces;        // number of floor() brightness bands of F1
uniform float u_driftPhase;      // host-resolved drift phase, radians (no time math)

const float WND_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / minDim;

  vec2 c = (0.5 * u_resolution) / minDim;
  vec2 wp = (uv - c) * u_cellScale + c * u_baseCellScale;

  vec3 w = voronoiF1F2(wp);
  float f1 = w.x;
  float cellHash = w.z;

  // Terraced F1 distance — quantised height bands per cell.
  float terraceF = floor(f1 * u_terraces);
  float terraceN = terraceF / u_terraces;       // [0,1)-ish band index

  // Per-cell drifting brightness.
  float driftArg = u_driftPhase + cellHash * WND_TWO_PI;
  float drift = 0.5 + 0.5 * sin(driftArg);

  int brightIdx = int(cellHash * 7.0) + 1;
  brightIdx = clamp(brightIdx, 1, PALETTE_SIZE - 1);
  vec3 base = paletteRGB(0);
  vec3 bright = paletteRGB(brightIdx);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard terrace bucketing, must match CPU generate().
    float band = mod(terraceF, 2.0);
    float bandLit = (band < 0.5) ? 1.0 : 0.5;
    float litLevel = drift * bandLit;
    rgb = mix(base, bright, litLevel);
  } else {
    // Animated branch — smooth terrace falloff drifting over time.
    float soft = 0.5 + 0.5 * cos(terraceN * WND_TWO_PI);
    float litLevel = drift * soft;
    rgb = mix(base, bright, litLevel);
  }

  outColor = vec4(rgb, 1.0);
}
