// =============================================================================
//   cellular-membrane-breathe — glowing cell membranes that breathe in/out
//   Cells, Voronoi & Packing animated batch (basic-166, epic pgen#2957)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare. transform →
//   patternFragCoord(); helpers2 → voronoiF1F2().
//
//   NO TIME MATH. Motion from host-resolved u_breathePhase. u_modActive == 0.0
//   gates the static byte-match branch.
//
//   VISUAL: only the membrane (the F2−F1 boundary between neighbouring cells)
//   is lit; interiors stay dark. The membrane glow brightness breathes per-cell
//   with u_breathePhase + a per-cell hash, so the whole web of membranes swells
//   and fades like a living tissue. Dark base, bright palette membranes.

uniform float u_cellScale;       // cells across shorter axis (granularity folded)
uniform float u_baseCellScale;   // pre-granularity scale, for center anchor
uniform float u_membrane;        // membrane half-width threshold on (F2−F1)
uniform float u_breathePhase;    // host-resolved breathe phase, radians (no time math)

const float CMB_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / minDim;

  vec2 c = (0.5 * u_resolution) / minDim;
  vec2 wp = (uv - c) * u_cellScale + c * u_baseCellScale;

  vec3 w = voronoiF1F2(wp);
  float f1 = w.x;
  float f2 = w.y;
  float cellHash = w.z;

  float edge = f2 - f1;                    // ~0 on a membrane, large in interiors
  float onMembrane = (edge < u_membrane) ? 1.0 : 0.0;

  float breatheArg = u_breathePhase + cellHash * CMB_TWO_PI;
  float breathe = 0.5 + 0.5 * sin(breatheArg);

  int brightIdx = int(cellHash * 7.0) + 1;
  brightIdx = clamp(brightIdx, 1, PALETTE_SIZE - 1);
  vec3 base = paletteRGB(0);
  vec3 bright = paletteRGB(brightIdx);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard membrane mask, must match CPU generate().
    float litLevel = (onMembrane > 0.5) ? breathe : 0.0;
    rgb = mix(base, bright, litLevel);
  } else {
    // Animated branch — soft membrane falloff that breathes over time.
    float soft = 1.0 - smoothstep(0.0, u_membrane, edge);
    float litLevel = soft * breathe;
    rgb = mix(base, bright, litLevel);
  }

  outColor = vec4(rgb, 1.0);
}
