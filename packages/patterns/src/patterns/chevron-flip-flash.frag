// =============================================================================
//   chevron-flip-flash — chevron grid that flashes/swaps colors on flip
//   GLSL Animated Patterns — zigzag-chevron batch (basic-147, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the flip arrives via host-resolved u_flip.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;     // px per cell = BASE_CELL * granularity
uniform float u_baseCellScale; // pre-granularity base cell (root-point recenter)
uniform float u_flip;          // host-resolved flip phase -1..1
uniform float u_thickness;     // chevron band thickness
uniform float u_fgIndex;       // base fg index (0..5)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float recenter = u_baseCellScale / u_cellScale;
  float wpx = ((fragCoord.x - c.x) + c.x * recenter) / u_cellScale;
  float wpy = ((fragCoord.y - c.y) + c.y * recenter) / u_cellScale;

  float row = floor(wpy);
  float fracY = wpy - row;
  float col = floor(wpx);
  float fracX = wpx - col;

  float tri = abs(fracX - 0.5) * 2.0;
  float front = abs(fracY - tri);

  int idxA = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int idxB = clamp(int(u_fgIndex) + 2, 0, PALETTE_SIZE - 1);
  float flipped = (u_flip < 0.0) ? 1.0 : 0.0;

  int idx;
  if (front < u_thickness * 0.5) {
    float parity = mod(col + row, 2.0);
    if (parity < 0.0) parity += 2.0;
    bool useA = mod(parity + flipped, 2.0) < 0.5;
    idx = useA ? idxA : idxB;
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
