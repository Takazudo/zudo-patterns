// =============================================================================
//   scallop-color-swap — seigaiha scallop rows whose two colors swap on a flip
//   GLSL Animated Patterns — waves-scallops batch (basic-148, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the swap arrives via host-resolved u_swap.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;     // px per cell = BASE_CELL * granularity
uniform float u_baseCellScale; // pre-granularity base cell (root-point recenter)
uniform float u_swap;          // host-resolved swap phase -1..1
uniform float u_ringCount;     // concentric arc ring count
uniform float u_fgIndex;       // fg color A (0..6)
uniform float u_fgIndex2;      // fg color B (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float recenter = u_baseCellScale / u_cellScale;
  float wpx = (fragCoord.x - c.x) + c.x * recenter;
  float wpy = (fragCoord.y - c.y) + c.y * recenter;

  float rowIdx = floor(wpy / u_cellScale);
  float fracY = (wpy / u_cellScale) - rowIdx;
  float shift = mod(rowIdx, 2.0) * 0.5;

  float ux = (wpx / u_cellScale) + shift;
  float fracX = ux - floor(ux);
  float ddx = fracX - 0.5;
  float dist = sqrt(ddx * ddx + fracY * fracY);
  float ring = floor(dist * (u_ringCount * 2.0));

  float swapFlag = (u_swap >= 0.0) ? 0.0 : 1.0;
  float rowParity = mod(rowIdx, 2.0);
  if (rowParity < 0.0) rowParity += 2.0;
  bool useA = mod(rowParity + swapFlag, 2.0) < 0.5;

  int litIdx1 = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int litIdx2 = clamp(int(u_fgIndex2) + 1, 0, PALETTE_SIZE - 1);
  int lit = useA ? litIdx1 : litIdx2;

  float par = mod(ring, 2.0);
  if (par < 0.0) par += 2.0;
  int idx = (par < 0.5) ? lit : 0;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
