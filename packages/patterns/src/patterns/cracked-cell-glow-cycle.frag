// =============================================================================
//   cracked-cell-glow-cycle — cracks between cells glowing on a cycle
//   Cells, Voronoi & Packing animated batch (basic-166, epic pgen#2957)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare. transform →
//   patternFragCoord(); helpers2 → voronoiF1F2().
//
//   NO TIME MATH. Motion from host-resolved u_glowPhase. u_modActive == 0.0
//   gates the static byte-match branch.
//
//   VISUAL: the cell interiors are filled dark and the thin crack network (the
//   F2−F1 boundary between neighbouring cells) glows. The crack glow cycles
//   per-cell with u_glowPhase + a per-cell hash, so the cracks pulse with light
//   travelling around the network. Dark base, bright palette cracks.

uniform float u_cellScale;       // cells across shorter axis (granularity folded)
uniform float u_baseCellScale;   // pre-granularity scale, for center anchor
uniform float u_crackWidth;      // crack half-width threshold on (F2−F1)
uniform float u_glowPhase;       // host-resolved glow phase, radians (no time math)

const float CCG_TWO_PI = 6.28318530717958647692;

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

  float edge = f2 - f1;                       // ~0 on a crack, large in interiors
  float onCrack = (edge < u_crackWidth) ? 1.0 : 0.0;

  float glowArg = u_glowPhase + cellHash * CCG_TWO_PI;
  float glow = 0.5 + 0.5 * sin(glowArg);

  int brightIdx = int(cellHash * 7.0) + 1;
  brightIdx = clamp(brightIdx, 1, PALETTE_SIZE - 1);
  vec3 base = paletteRGB(0);
  vec3 bright = paletteRGB(brightIdx);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard crack mask, must match CPU generate().
    float litLevel = (onCrack > 0.5) ? glow : 0.0;
    rgb = mix(base, bright, litLevel);
  } else {
    // Animated branch — soft crack falloff that glows over time.
    float soft = 1.0 - smoothstep(0.0, u_crackWidth, edge);
    float litLevel = soft * glow;
    rgb = mix(base, bright, litLevel);
  }

  outColor = vec4(rgb, 1.0);
}
