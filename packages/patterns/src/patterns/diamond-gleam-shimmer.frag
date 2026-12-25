// =============================================================================
//   diamond-gleam-shimmer — diamond grid with diagonal gleam/shimmer sweep
//   GLSL Animated Patterns — triangles-diamonds batch (basic-146, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the shimmer phase arrives via host-resolved u_shimmer.

uniform float u_cellScale;     // px per cell = BASE_CELL * granularity
uniform float u_baseCellScale; // pre-granularity base cell
uniform float u_shimmer;       // host-resolved shimmer phase -1..1
uniform float u_fgIndex;       // fg index for color A (0..6)
uniform float u_fgIndex2;      // fg index for color B (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float recenter = u_baseCellScale / u_cellScale;
  vec2 wp = (fragCoord - c) + c * recenter;

  float du = (wp.x + wp.y) / u_cellScale;
  float dv = (wp.x - wp.y) / u_cellScale;
  float col = floor(du);
  float row = floor(dv);

  float parity = mod(col + row, 2.0);
  if (parity < 0.0) parity += 2.0;

  float diag = du + dv;
  float shimmerVal = sin(diag * 3.14159 * 0.5 + u_shimmer * 3.14159);

  int litIdx1 = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int litIdx2 = clamp(int(u_fgIndex2) + 1, 0, PALETTE_SIZE - 1);
  int colorPick = (shimmerVal > 0.0) ? litIdx1 : litIdx2;
  int idx = (parity < 0.5) ? 0 : colorPick;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
