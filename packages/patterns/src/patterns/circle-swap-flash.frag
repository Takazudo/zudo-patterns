// =============================================================================
//   circle-swap-flash — a grid of discs whose two colors swap on a flip
//   GLSL Animated Patterns — circles-rings batch (basic-149, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the swap arrives via host-resolved u_swap.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;     // px per cell = BASE_CELL * granularity
uniform float u_baseCellScale; // pre-granularity base cell (root-point recenter)
uniform float u_swap;          // host-resolved swap phase -1..1
uniform float u_fillRatio;     // disc radius relative to cell
uniform float u_fgIndex;       // fg color A (0..6)
uniform float u_fgIndex2;      // fg color B (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float recenter = u_baseCellScale / u_cellScale;
  float wpx = (fragCoord.x - c.x) + c.x * recenter;
  float wpy = (fragCoord.y - c.y) + c.y * recenter;

  float ux = wpx / u_cellScale;
  float uy = wpy / u_cellScale;
  float cellx = floor(ux);
  float celly = floor(uy);
  float fx = (ux - cellx) - 0.5;
  float fy = (uy - celly) - 0.5;
  float d = sqrt(fx * fx + fy * fy);
  float rad = 0.5 * u_fillRatio;

  float swapFlag = (u_swap >= 0.0) ? 0.0 : 1.0;
  float parity = mod(cellx + celly, 2.0);
  if (parity < 0.0) parity += 2.0;
  bool useA = mod(parity + swapFlag, 2.0) < 0.5;

  int litIdx1 = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int litIdx2 = clamp(int(u_fgIndex2) + 1, 0, PALETTE_SIZE - 1);
  int lit = useA ? litIdx1 : litIdx2;
  int idx = (d < rad) ? lit : 0;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
