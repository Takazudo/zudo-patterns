// =============================================================================
//   check-diagonal-crawl — diagonal band of inverted checks crawling across
//   GLSL Animated Patterns — checks-plaids batch (basic-145, pgen#2944)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the band crawls via host-resolved u_march.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;      // px per cell = baseCell * granularity
uniform float u_baseCellScale;  // pre-granularity base cell (root-point recenter)
uniform float u_march;          // host-resolved band offset in cells (motion carrier)
uniform float u_bandWidth;      // inverted-band width in cells
uniform float u_fgIndex;        // fg index for the lit checks (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  vec2 wp = (fragCoord - c) + c * (u_baseCellScale / u_cellScale);
  vec2 cell = floor(wp / u_cellScale);

  float parity = mod(cell.x + cell.y, 2.0);

  // Diagonal coordinate (cell.x + cell.y) selects a repeating band; the band
  // crawls with u_march. Cells inside the band have their parity inverted.
  float diag = cell.x + cell.y - u_march;
  float bandPos = mod(diag, u_bandWidth * 2.0);
  bool inBand = bandPos < u_bandWidth;
  if (inBand) parity = 1.0 - parity;

  int idx = (parity < 0.5) ? 0 : clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
