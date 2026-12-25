// =============================================================================
//   voronoi-cell-pulse — solid Voronoi cells throbbing on a travelling wave
//   Cells, Voronoi & Packing animated batch (basic-166, epic pgen#2957)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. transform → patternFragCoord(); helpers2 → voronoiF1F2().
//
//   NO TIME MATH. Motion comes entirely from the host-resolved u_pulsePhase
//   uniform. u_modActive == 0.0 gates the static byte-match branch.
//
//   VISUAL: each Voronoi cell is filled with a bright palette color chosen by
//   its hash. Cell brightness throbs on a travelling wave (cell-id offset +
//   per-cell hash). u_pulsePhase scrolls the wave. A thin dark edge near the
//   F2−F1 cell boundary separates neighbours.

uniform float u_cellScale;       // cells across shorter axis (granularity folded)
uniform float u_baseCellScale;   // pre-granularity scale, for center anchor
uniform float u_edgeWidth;       // dark cell-boundary thickness (F2−F1 threshold)
uniform float u_waveScale;       // spatial frequency of the travelling pulse
uniform float u_pulsePhase;      // host-resolved phase, radians (no time math)

const float VCP_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / minDim;

  // Granularity Root Point — scale about the canvas CENTER (identity-at-1).
  vec2 c = (0.5 * u_resolution) / minDim;
  vec2 wp = (uv - c) * u_cellScale + c * u_baseCellScale;

  vec3 w = voronoiF1F2(wp);
  float f1 = w.x;
  float f2 = w.y;
  float cellHash = w.z;

  vec2 cellId = floor(wp);
  float wavePos = dot(cellId, vec2(0.7, 0.3)) * u_waveScale;
  float pulseArg = u_pulsePhase + wavePos + cellHash * VCP_TWO_PI;
  float pulse = 0.5 + 0.5 * sin(pulseArg);

  // Dark cell boundary where the two nearest features are nearly equidistant.
  float edge = f2 - f1;
  float onEdge = (edge < u_edgeWidth) ? 1.0 : 0.0;

  int brightIdx = int(cellHash * 7.0) + 1;
  brightIdx = clamp(brightIdx, 1, PALETTE_SIZE - 1);
  vec3 base = paletteRGB(0);
  vec3 bright = paletteRGB(brightIdx);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard pulse bucketing, must match CPU generate() exactly.
    float lit = (pulse < 0.5) ? 0.35 : 1.0;       // hard two-level throb
    float litLevel = (onEdge > 0.5) ? 0.0 : lit;  // edges fall to base color
    rgb = mix(base, bright, litLevel);
  } else {
    // Animated branch — smooth throb + soft edge for a glowing membrane look.
    float soft = onEdge > 0.5 ? 0.0 : pulse;
    rgb = mix(base, bright, soft);
  }

  outColor = vec4(rgb, 1.0);
}
