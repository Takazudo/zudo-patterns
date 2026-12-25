// =============================================================================
//   star-twinkle-pulse — center rings that twinkle their lit color (animated)
//   GLSL Animated Patterns — crosses-stars-icons batch (basic-150, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the twinkle arrives via host-resolved u_twinkle.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;   // px per ring = BASE_CELL * granularity
uniform float u_twinkle;     // host-resolved twinkle phase -1..1 (motion carrier)
uniform float u_fgIndex;     // base ring fg index (0..5)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float dx = fragCoord.x - c.x;
  float dy = fragCoord.y - c.y;
  float dist = sqrt(dx * dx + dy * dy);
  float ring = floor(dist / u_cellScale);

  float parity = mod(ring, 2.0);
  if (parity < 0.0) parity += 2.0;

  int litIdx = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int brightIdx = clamp(int(u_fgIndex) + 2, 0, PALETTE_SIZE - 1);
  int ringIdx = (u_twinkle >= 0.0) ? litIdx : brightIdx;
  int idx = (parity < 0.5) ? ringIdx : 0;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
