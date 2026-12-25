// =============================================================================
//   star-sweep-fade — center rings crossed by a vertical sweep band (animated)
//   GLSL Animated Patterns — crosses-stars-icons batch (basic-150, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the sweep slide arrives via host-resolved u_sweep.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;   // px per ring = BASE_CELL * granularity
uniform float u_sweep;       // host-resolved sweep phase -1..1 (motion carrier)
uniform float u_bandWidth;   // vertical sweep band width (0..1)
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

  float sx = fragCoord.x / u_resolution.x + u_sweep;
  float wrap = abs(fract(sx) - 0.5);
  bool inBand = wrap < (u_bandWidth * 0.5);

  int litIdx = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int fadeIdx = clamp(int(u_fgIndex) + 2, 0, PALETTE_SIZE - 1);
  int idx = 0;
  if (parity < 0.5) idx = inBand ? fadeIdx : litIdx;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
