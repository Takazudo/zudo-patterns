// =============================================================================
//   zigzag-gleam-shimmer — zigzag bands with diagonal gleam/shimmer sweep
//   GLSL Animated Patterns — zigzag-chevron batch (basic-147, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the shimmer phase arrives via host-resolved u_shimmer.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;     // px per cell = BASE_CELL * granularity
uniform float u_baseCellScale; // pre-granularity base cell
uniform float u_shimmer;       // host-resolved shimmer phase -1..1
uniform float u_thickness;     // zigzag line thickness
uniform float u_fgIndex;       // fg index for color A (0..6)
uniform float u_fgIndex2;      // fg index for color B (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float recenter = u_baseCellScale / u_cellScale;
  vec2 wp = (fragCoord - c) + c * recenter;

  float colf = wp.x / u_cellScale;
  float rowf = wp.y / u_cellScale;
  float fracX = colf - floor(colf);
  float fracY = rowf - floor(rowf);

  float tri = abs(fracX - 0.5) * 2.0;
  float front = abs(fracY - tri);

  float diag = colf + rowf;
  float shimmerVal = sin(diag * 3.14159 * 0.5 + u_shimmer * 3.14159);

  int litIdx1 = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int litIdx2 = clamp(int(u_fgIndex2) + 1, 0, PALETTE_SIZE - 1);
  int colorPick = (shimmerVal > 0.0) ? litIdx1 : litIdx2;
  int idx = (front < u_thickness * 0.5) ? colorPick : 0;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
