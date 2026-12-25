// =============================================================================
//   chevron-sweep-fade — chevron grid with a diagonal sweep band fade
//   GLSL Animated Patterns — zigzag-chevron batch (basic-147, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the sweep phase arrives via host-resolved u_sweep.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;     // px per cell = BASE_CELL * granularity
uniform float u_baseCellScale; // pre-granularity base cell (root-point recenter)
uniform float u_sweep;         // host-resolved sweep phase -1..1
uniform float u_thickness;     // chevron band thickness
uniform float u_fgIndex;       // base chevron color (0..6)
uniform float u_fgIndex2;      // sweep highlight color (0..6)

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

  float sweepPos = u_sweep * 0.5 + 0.5;
  float nx = fragCoord.x / u_resolution.x;
  float inSweep = (abs(nx - sweepPos) < 0.18) ? 1.0 : 0.0;

  int litIdx = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int hiIdx = clamp(int(u_fgIndex2) + 1, 0, PALETTE_SIZE - 1);

  int idx;
  if (front < u_thickness * 0.5) {
    idx = (inSweep > 0.5) ? hiIdx : litIdx;
  } else {
    idx = 0;
  }

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
