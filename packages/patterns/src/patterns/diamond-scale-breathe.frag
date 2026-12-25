// =============================================================================
//   diamond-scale-breathe — diamond grid whose cell size breathes
//   GLSL Animated Patterns — triangles-diamonds batch (basic-146, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the breathing factor arrives via host-resolved u_breathe.

uniform float u_cellScale;    // px per cell = BASE_CELL * granularity
uniform float u_baseCellScale; // pre-granularity base cell (root-point recenter)
uniform float u_breathe;      // host-resolved breathe phase -1..1
uniform float u_breatheAmp;   // max relative scale change
uniform float u_fgIndex;      // fg index for diamond color (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float eff = u_cellScale * (1.0 + u_breathe * u_breatheAmp);
  // Center-anchor
  vec2 wp = (fragCoord - c) + c * (u_baseCellScale / eff);

  // Diamond grid: 45-degree rotation
  float du = (wp.x + wp.y) / eff;
  float dv = (wp.x - wp.y) / eff;
  float col = floor(du);
  float row = floor(dv);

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
