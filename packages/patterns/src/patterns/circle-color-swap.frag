// =============================================================================
//   circle-color-swap — center rings whose two colors swap on a flip
//   GLSL Animated Patterns — circles-rings batch (basic-149, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the swap arrives via host-resolved u_swap.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;   // px per ring = BASE_CELL * granularity
uniform float u_swap;        // host-resolved swap phase -1..1
uniform float u_fgIndex;     // fg color A (0..6)
uniform float u_fgIndex2;    // fg color B (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float dx = fragCoord.x - c.x;
  float dy = fragCoord.y - c.y;
  float dist = sqrt(dx * dx + dy * dy);
  float ring = floor(dist / u_cellScale);

  float swapFlag = (u_swap >= 0.0) ? 0.0 : 1.0;
  float parity = mod(ring, 2.0);
  if (parity < 0.0) parity += 2.0;
  bool useA = mod(parity + swapFlag, 2.0) < 0.5;

  int litIdx1 = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int litIdx2 = clamp(int(u_fgIndex2) + 1, 0, PALETTE_SIZE - 1);
  int idx = useA ? litIdx1 : litIdx2;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
