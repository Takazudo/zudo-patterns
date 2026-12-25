// =============================================================================
//   circle-scale-breathe — concentric center rings whose spacing breathes
//   GLSL Animated Patterns — circles-rings batch (basic-149, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the breathing factor arrives via host-resolved u_breathe.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;   // px per ring = BASE_CELL * granularity
uniform float u_breathe;     // host-resolved breathe phase -1..1
uniform float u_breatheAmp;  // max relative scale change
uniform float u_fgIndex;     // fg index for ring color (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float eff = u_cellScale * (1.0 + u_breathe * u_breatheAmp);
  float dx = fragCoord.x - c.x;
  float dy = fragCoord.y - c.y;
  float dist = sqrt(dx * dx + dy * dy);
  float ring = floor(dist / eff);

  int litIdx = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  float par = mod(ring, 2.0);
  if (par < 0.0) par += 2.0;
  int idx = (par < 0.5) ? litIdx : 0;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
