// =============================================================================
//   rhombus-sweep-fade — rhombus tessellation with sweep animation
//   GLSL Animated Patterns — triangles-diamonds batch (basic-146, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the sweep phase arrives via host-resolved u_sweep.

uniform float u_cellScale;     // px per cell = BASE_CELL * granularity
uniform float u_baseCellScale; // pre-granularity base cell
uniform float u_sweep;         // host-resolved sweep phase -1..1
uniform float u_shear;         // rhombus lean factor (0.2..0.8)
uniform float u_fgIndex;       // fg index for rhombus color (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float recenter = u_baseCellScale / u_cellScale;
  vec2 wp = (fragCoord - c) + c * recenter;

  float wpy = wp.y;
  float row = floor(wpy / u_cellScale);
  float gx = wp.x - wpy * u_shear;
  float eff_x = gx - u_sweep * u_cellScale;
  float col = floor(eff_x / u_cellScale);

  float parity = mod(col + row, 2.0);
  if (parity < 0.0) parity += 2.0;

  int litIdx = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int idx = (parity < 0.5) ? 0 : litIdx;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
