// =============================================================================
//   wave-ripple-warp — checker grid warped by a radial ripple
//   GLSL Animated Patterns — waves-scallops batch (basic-148, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the ripple warp phase arrives via host-resolved u_warp.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;     // px per cell = BASE_CELL * granularity
uniform float u_baseCellScale; // pre-granularity base cell (root-point recenter)
uniform float u_warp;          // host-resolved ripple warp phase -1..1
uniform float u_warpAmp;       // max warp displacement in cells
uniform float u_rippleFreq;    // radial ripple frequency
uniform float u_fgIndex;       // fg index for cell color (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float recenter = u_baseCellScale / u_cellScale;
  float wpx = (fragCoord.x - c.x) + c.x * recenter;
  float wpy = (fragCoord.y - c.y) + c.y * recenter;

  float ndx = wpx / u_cellScale;
  float ndy = wpy / u_cellScale;
  float radius = sqrt(ndx * ndx + ndy * ndy);
  float ripple = sin(radius * u_rippleFreq * 6.2831855 - u_warp * 6.2831855) * u_warpAmp;
  float ux = ndx + ripple;
  float uy = ndy + ripple;
  float cxi = floor(ux);
  float cyi = floor(uy);

  float parity = mod(cxi + cyi, 2.0);
  if (parity < 0.0) parity += 2.0;

  int litIdx = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int idx = (parity < 0.5) ? litIdx : 0;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
