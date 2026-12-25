// =============================================================================
//   chevron-glide-march — chevron bands that march sideways
//   GLSL Animated Patterns — zigzag-chevron batch (basic-147, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the march offset arrives via host-resolved u_march.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;     // px per cell = BASE_CELL * granularity
uniform float u_baseCellScale; // pre-granularity base cell (root-point recenter)
uniform float u_march;         // host-resolved horizontal march phase -1..1
uniform float u_thickness;     // chevron band thickness 0.2..0.8
uniform float u_fgIndex;       // fg index for chevron color (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float recenter = u_baseCellScale / u_cellScale;
  float wpx = (fragCoord.x - c.x) + c.x * recenter - u_march * u_cellScale;
  float wpy = (fragCoord.y - c.y) + c.y * recenter;

  float rowf = wpy / u_cellScale;
  float fracY = rowf - floor(rowf);
  float colf = wpx / u_cellScale;
  float fracX = colf - floor(colf);

  float tri = abs(fracX - 0.5) * 2.0;
  float front = abs(fracY - tri);

  int litIdx = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int idx = (front < u_thickness * 0.5) ? litIdx : 0;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
