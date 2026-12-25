// =============================================================================
//   triangle-color-swap — triangle grid where color swaps between two fg colors
//   GLSL Animated Patterns — triangles-diamonds batch (basic-146, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the swap phase arrives via host-resolved u_swap.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;     // px per triangle width = BASE_CELL * granularity
uniform float u_baseCellScale; // pre-granularity base cell
uniform float u_swap;          // host-resolved swap phase -1..1
uniform float u_fgIndex;       // fg index for color A (0..6)
uniform float u_fgIndex2;      // fg index for color B (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float triW = u_cellScale;
  float triH = triW * 0.8660254;

  float recenter = u_baseCellScale / u_cellScale;
  float wpx = (fragCoord.x - c.x) + c.x * recenter;
  float wpy = (fragCoord.y - c.y) + c.y * recenter;

  float col = floor(wpx / triW);
  float row = floor(wpy / triH);
  float localX = wpx - col * triW;
  float localY = wpy - row * triH;

  float threshold = (1.0 - localX / triW) * triH;
  float isUp = (localY < threshold) ? 1.0 : 0.0;
  float parity = mod(col + row, 2.0);
  if (parity < 0.0) parity += 2.0;

  float swapFlag = (u_swap >= 0.0) ? 0.0 : 1.0;
  float swapped = mod(isUp + swapFlag, 2.0);

  int litIdx1 = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int litIdx2 = clamp(int(u_fgIndex2) + 1, 0, PALETTE_SIZE - 1);
  int colorPick = (swapped > 0.5) ? litIdx1 : litIdx2;
  int idx = (parity < 0.5) ? 0 : colorPick;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
