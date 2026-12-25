// =============================================================================
//   circle-gleam-shimmer — center rings with a sliding diagonal gleam band
//   GLSL Animated Patterns — circles-rings batch (basic-149, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the gleam slide arrives via host-resolved u_gleam.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;   // px per ring = BASE_CELL * granularity
uniform float u_gleam;       // host-resolved gleam phase -1..1
uniform float u_gleamWidth;  // diagonal gleam band width (0..1)
uniform float u_fgIndex;     // ring color (0..6)
uniform float u_gleamIndex;  // gleam highlight color (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float invW = 1.0 / max(1.0, u_resolution.x);
  float dx = fragCoord.x - c.x;
  float dy = fragCoord.y - c.y;
  float dist = sqrt(dx * dx + dy * dy);
  float ring = floor(dist / u_cellScale);

  float par = mod(ring, 2.0);
  if (par < 0.0) par += 2.0;
  bool baseLit = (par < 0.5);

  float diag = (fragCoord.x * invW + fragCoord.y * invW) + u_gleam;
  float band = diag - floor(diag);
  bool inGleam = (band < u_gleamWidth);

  int litIdx = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int gleamLit = clamp(int(u_gleamIndex) + 1, 0, PALETTE_SIZE - 1);
  int idx = baseLit ? (inGleam ? gleamLit : litIdx) : 0;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
