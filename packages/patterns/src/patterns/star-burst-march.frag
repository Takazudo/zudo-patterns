// =============================================================================
//   star-burst-march — concentric center rings that march outward (animated)
//   GLSL Animated Patterns — crosses-stars-icons batch (basic-150, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the march offset arrives via host-resolved u_march.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;   // px per ring = BASE_CELL * granularity
uniform float u_march;       // host-resolved march phase -1..1 (motion carrier)
uniform float u_fgIndex;     // fg index for ring color (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float dx = fragCoord.x - c.x;
  float dy = fragCoord.y - c.y;
  float dist = sqrt(dx * dx + dy * dy);
  float band = dist / u_cellScale + u_march;
  float ring = floor(band);

  float parity = mod(ring, 2.0);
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
