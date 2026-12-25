// =============================================================================
//   delaunay-edge-flow — Delaunay-style edge network with flowing light
//   Cells, Voronoi & Packing animated batch (basic-166, epic pgen#2957)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare. transform →
//   patternFragCoord(); helpers2 → voronoiF1F2().
//
//   NO TIME MATH. Motion from host-resolved u_flowPhase. u_modActive == 0.0
//   gates the static byte-match branch.
//
//   VISUAL: the dual edge network (the F2−F1 cell boundaries — the Delaunay-like
//   edges between feature points) is lit while interiors stay dark. A travelling
//   wave (cell-id offset + per-cell hash) flows light along the edges, scrolled
//   by u_flowPhase. Dark base, bright palette edges.

uniform float u_cellScale;       // cells across shorter axis (granularity folded)
uniform float u_baseCellScale;   // pre-granularity scale, for center anchor
uniform float u_edgeWidth;       // edge half-width threshold on (F2−F1)
uniform float u_flowScale;       // spatial frequency of the travelling flow
uniform float u_flowPhase;       // host-resolved flow phase, radians (no time math)

const float DEF_TWO_PI = 6.28318530717958647692;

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

  float edge = f2 - f1;                       // ~0 on an edge, large in interiors
  float onEdge = (edge < u_edgeWidth) ? 1.0 : 0.0;

  vec2 cellId = floor(wp);
  float flowPos = dot(cellId, vec2(0.6, 0.4)) * u_flowScale;
  float flowArg = u_flowPhase + flowPos + cellHash * DEF_TWO_PI;
  float flow = 0.5 + 0.5 * sin(flowArg);

  int brightIdx = int(cellHash * 7.0) + 1;
  brightIdx = clamp(brightIdx, 1, PALETTE_SIZE - 1);
  vec3 base = paletteRGB(0);
  vec3 bright = paletteRGB(brightIdx);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard edge mask, must match CPU generate().
    float litLevel = (onEdge > 0.5) ? flow : 0.0;
    rgb = mix(base, bright, litLevel);
  } else {
    // Animated branch — soft edge falloff that flows over time.
    float soft = 1.0 - smoothstep(0.0, u_edgeWidth, edge);
    float litLevel = soft * flow;
    rgb = mix(base, bright, litLevel);
  }

  outColor = vec4(rgb, 1.0);
}
