// =============================================================================
//   chevron-scale-breathe — chevron grid whose cell size breathes
//   GLSL Animated Patterns — zigzag-chevron batch (basic-147, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the breathing factor arrives via host-resolved u_breathe.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;     // px per cell = BASE_CELL * granularity
uniform float u_baseCellScale; // pre-granularity base cell (root-point recenter)
uniform float u_breathe;       // host-resolved breathe phase -1..1
uniform float u_breatheAmp;    // max relative scale change
uniform float u_thickness;     // chevron band thickness
uniform float u_fgIndex;       // fg index for chevron color (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float eff = u_cellScale * (1.0 + u_breathe * u_breatheAmp);
  float recenter = u_baseCellScale / eff;
  vec2 wp = (fragCoord - c) + c * recenter;

  float colf = wp.x / eff;
  float rowf = wp.y / eff;
  float fracX = colf - floor(colf);
  float fracY = rowf - floor(rowf);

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
