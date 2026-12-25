// =============================================================================
//   zigzag-wave-warp — zigzag bands whose teeth warp/ripple with a phase
//   GLSL Animated Patterns — zigzag-chevron batch (basic-147, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the warp arrives via host-resolved u_warp.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;     // px per cell = BASE_CELL * granularity
uniform float u_baseCellScale; // pre-granularity base cell (root-point recenter)
uniform float u_warp;          // host-resolved warp phase -1..1
uniform float u_warpAmp;       // warp amplitude
uniform float u_thickness;     // zigzag line thickness
uniform float u_fgIndex;       // fg index for zigzag color (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float recenter = u_baseCellScale / u_cellScale;
  float wpy = (fragCoord.y - c.y) + c.y * recenter;

  float rowf = wpy / u_cellScale;
  float fracY = rowf - floor(rowf);
  float warpShift = u_warp * u_warpAmp;
  float warpX = warpShift * fracY;

  float wpx = ((fragCoord.x - c.x) + c.x * recenter) / u_cellScale;
  float colf = wpx + warpX;
  float fracX = colf - floor(colf);

  float tri = abs(fracX - 0.5) * 2.0;
  float dist = abs(fracY - tri);

  int litIdx = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int idx = (dist < u_thickness * 0.5) ? litIdx : 0;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
